import { connect, type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { requestIdAtual } from './contexto';
import type { Fila, MensagemJob, MensagemRecebida } from './fila';
import { Logger } from './logger';

export const EXCHANGE_JOBS = 'prdal.jobs';
export const FILA_JOBS = 'prdal.jobs';
export const CHAVE_JOBS = 'prdal.jobs';

const ESPERA_INICIAL_MS = 500;
const ESPERA_MAXIMA_MS = 30_000;
const CABECALHO_ENTREGAS = 'x-delivery-count';

type Env = Record<string, string | undefined>;

export function configuracaoRabbitMq(env: Env = process.env) {
  const url = env.RABBITMQ_URL?.trim();
  if (!url) throw new Error('RABBITMQ_URL ausente; defina a URL do RabbitMQ quando FILA_MODO=rabbitmq');
  return { url };
}

export function esperaDaReconexao(tentativa: number, sorteio: () => number = Math.random): number {
  const teto = Math.min(ESPERA_INICIAL_MS * 2 ** tentativa, ESPERA_MAXIMA_MS);
  return Math.floor(teto / 2 + sorteio() * (teto / 2));
}

export function recebimentosDe(mensagem: Pick<ConsumeMessage, 'properties'>): number {
  const anteriores = Number(mensagem.properties.headers?.[CABECALHO_ENTREGAS] ?? 0);
  return (Number.isFinite(anteriores) && anteriores > 0 ? anteriores : 0) + 1;
}

interface Conectado {
  conexao: ChannelModel;
  publicacao: ConfirmChannel;
  consumo: Channel;
}

interface Espera {
  resolver(mensagens: MensagemRecebida[]): void;
  relogio: NodeJS.Timeout;
}

export interface OpcoesFilaRabbitMq {
  prefetch: number;
  escritor?: ConstructorParameters<typeof Logger>[1];
}

export class FilaRabbitMq implements Fila {
  private readonly logger: Logger;
  private readonly url: string;
  private readonly entregues: ConsumeMessage[] = [];
  private readonly esperas: Espera[] = [];
  private readonly emAberto = new Map<string, { canal: Channel; mensagem: ConsumeMessage }>();
  private readonly devolucoes = new Set<NodeJS.Timeout>();
  private atual: Conectado | null = null;
  private conectando: Promise<Conectado> | null = null;
  private tentativas = 0;
  private religar: NodeJS.Timeout | null = null;
  private encerrada = false;
  private consumindo = false;

  constructor(private readonly opcoes: OpcoesFilaRabbitMq, env: Env = process.env) {
    this.url = configuracaoRabbitMq(env).url;
    this.logger = new Logger('FilaRabbitMq', opcoes.escritor);
  }

  async enviar(mensagem: MensagemJob, atrasoS = 0): Promise<void> {
    if (atrasoS <= 0) return this.publicar(mensagem);
    const correlacaoId = requestIdAtual() ?? mensagem.jobId;
    const relogio = setTimeout(() => {
      this.devolucoes.delete(relogio);
      this.publicar(mensagem, correlacaoId).catch((erro: Error) =>
        this.logger.warn('publicacao adiada falhou; a varredura reenfileira o job', { jobId: mensagem.jobId, erro: erro.message }),
      );
    }, atrasoS * 1000);
    relogio.unref();
    this.devolucoes.add(relogio);
  }

  async receber(esperaS: number, _visibilidadeS: number, sinal?: AbortSignal): Promise<MensagemRecebida[]> {
    const atual = await this.conectado();
    if (!this.consumindo) await this.consumir(atual);
    const pronta = this.entregues.shift();
    if (pronta) return [this.registrar(pronta)];
    if (sinal?.aborted) return [];
    return new Promise((resolver) => {
      const espera: Espera = {
        resolver: (mensagens) => {
          clearTimeout(espera.relogio);
          this.esperas.splice(this.esperas.indexOf(espera), 1);
          sinal?.removeEventListener('abort', aoAbortar);
          resolver(mensagens);
        },
        relogio: setTimeout(() => espera.resolver([]), esperaS * 1000),
      };
      const aoAbortar = () => espera.resolver([]);
      sinal?.addEventListener('abort', aoAbortar, { once: true });
      this.esperas.push(espera);
    });
  }

  async apagar(recibo: string): Promise<void> {
    const aberta = this.retirar(recibo);
    aberta?.canal.ack(aberta.mensagem);
  }

  async estender(): Promise<void> {}

  async devolver(recibo: string, esperaS: number): Promise<void> {
    const aberta = this.retirar(recibo);
    if (!aberta) return;
    if (esperaS <= 0) {
      aberta.canal.nack(aberta.mensagem, false, true);
      return;
    }
    const relogio = setTimeout(() => {
      this.devolucoes.delete(relogio);
      try {
        aberta.canal.nack(aberta.mensagem, false, true);
      } catch (erro) {
        this.logger.warn('devolucao adiada falhou; o broker reenvia ao reconectar', { erro: (erro as Error).message });
      }
    }, esperaS * 1000);
    relogio.unref();
    this.devolucoes.add(relogio);
  }

  async descartarParaMortas(recibo: string): Promise<void> {
    const aberta = this.retirar(recibo);
    aberta?.canal.nack(aberta.mensagem, false, false);
  }

  async verificar(): Promise<void> {
    const { conexao } = await this.conectado();
    const canal = await conexao.createChannel();
    canal.on('error', () => undefined);
    try {
      await canal.checkQueue(FILA_JOBS);
    } finally {
      await canal.close().catch(() => undefined);
    }
  }

  async encerrar(): Promise<void> {
    this.encerrada = true;
    if (this.religar) clearTimeout(this.religar);
    for (const relogio of this.devolucoes) clearTimeout(relogio);
    this.devolucoes.clear();
    for (const espera of [...this.esperas]) espera.resolver([]);
    const atual = this.atual;
    this.atual = null;
    await atual?.conexao.close().catch(() => undefined);
  }

  private async publicar(mensagem: MensagemJob, correlacaoId = requestIdAtual() ?? mensagem.jobId): Promise<void> {
    const { publicacao } = await this.conectado();
    await new Promise<void>((resolver, rejeitar) => {
      publicacao.publish(
        EXCHANGE_JOBS,
        CHAVE_JOBS,
        Buffer.from(JSON.stringify({ jobId: mensagem.jobId, tipo: mensagem.tipo })),
        {
          persistent: true,
          contentType: 'application/json',
          messageId: randomUUID(),
          headers: { correlacaoId, ocorridoEm: new Date().toISOString() },
        },
        (erro) => (erro ? rejeitar(new Error(`broker nao confirmou a publicacao: ${String(erro)}`)) : resolver()),
      );
    });
  }

  private registrar(mensagem: ConsumeMessage): MensagemRecebida {
    const recibo = randomUUID();
    this.emAberto.set(recibo, { canal: this.atual!.consumo, mensagem });
    return { corpo: mensagem.content.toString('utf8'), recibo, recebimentos: recebimentosDe(mensagem) };
  }

  private retirar(recibo: string) {
    const aberta = this.emAberto.get(recibo);
    this.emAberto.delete(recibo);
    if (!aberta || aberta.canal !== this.atual?.consumo) return null;
    return aberta;
  }

  private entregar(mensagem: ConsumeMessage | null): void {
    if (!mensagem) {
      this.logger.warn('consumo cancelado pelo broker; reconectando');
      if (this.atual) this.perder(this.atual);
      return;
    }
    const espera = this.esperas[0];
    if (espera) {
      espera.resolver([this.registrar(mensagem)]);
      return;
    }
    this.entregues.push(mensagem);
  }

  private async consumir(atual: Conectado): Promise<void> {
    this.consumindo = true;
    await this.iniciarConsumo(atual.consumo);
  }

  private async iniciarConsumo(consumo: Channel): Promise<void> {
    await consumo.prefetch(this.opcoes.prefetch);
    await consumo.consume(FILA_JOBS, (mensagem) => this.entregar(mensagem), { noAck: false });
  }

  private conectado(): Promise<Conectado> {
    if (this.atual) return Promise.resolve(this.atual);
    if (this.encerrada) return Promise.reject(new Error('fila encerrada'));
    this.conectando ??= this.abrir().finally(() => {
      this.conectando = null;
    });
    return this.conectando;
  }

  private async abrir(): Promise<Conectado> {
    let conexao: ChannelModel | null = null;
    try {
      conexao = await connect(this.url);
      const publicacao = await conexao.createConfirmChannel();
      const consumo = await conexao.createChannel();
      const conectado: Conectado = { conexao, publicacao, consumo };
      conexao.on('error', (erro: Error) => this.logger.warn('conexao com o rabbitmq falhou', { erro: erro.message }));
      for (const canal of [publicacao, consumo]) {
        canal.on('error', (erro: Error) => this.logger.warn('canal do rabbitmq falhou', { erro: erro.message }));
        canal.on('close', () => this.perder(conectado));
      }
      conexao.on('close', () => this.perder(conectado));
      this.atual = conectado;
      if (this.consumindo) await this.iniciarConsumo(consumo);
      this.tentativas = 0;
      this.logger.log('rabbitmq conectado', { prefetch: this.opcoes.prefetch });
      return conectado;
    } catch (erro) {
      this.atual = null;
      await conexao?.close().catch(() => undefined);
      this.logger.warn('rabbitmq indisponivel', { erro: (erro as Error).message });
      this.agendarReconexao();
      throw erro;
    }
  }

  private perder(conectado: Conectado): void {
    if (this.atual !== conectado) return;
    this.atual = null;
    this.entregues.length = 0;
    this.emAberto.clear();
    void conectado.conexao.close().catch(() => undefined);
    if (this.encerrada) return;
    this.logger.warn('canal do rabbitmq perdido; reconectando');
    this.agendarReconexao();
  }

  private agendarReconexao(): void {
    if (this.encerrada || this.religar) return;
    const espera = esperaDaReconexao(this.tentativas++);
    this.religar = setTimeout(() => {
      this.religar = null;
      this.conectado().catch(() => undefined);
    }, espera);
    this.religar.unref();
  }
}
