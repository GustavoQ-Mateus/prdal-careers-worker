import type { Prisma, PrismaClient } from '@prisma/client';
import { connect, type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { anexarConclusaoGeracaoNa, dadosDaNarracao, narrar } from './dominio';
import { Logger, type Escritor } from './logger';
import { sinais } from './sinais';

export const EXCHANGE_EVENTOS = 'prdal.eventos';
export const FILA_CONVERSA = 'prdal.eventos.conversa';
export const CONSUMIDOR_CONVERSA = 'conversa';

const LOTE_PUBLICACAO = 50;
const RESERVA_S = 30;

export type NomeEvento = 'curriculo.gerado' | 'curriculo.falhou' | 'oportunidade.registrada';

export interface CurriculoGerado {
  jobId: string;
  geracaoId: string;
  usuarioId: string;
  vagaId: string;
  curriculoId: string;
  scoreInicial: number;
  scoreFinal: number;
  degradacao?: string;
}

export interface CurriculoFalhou {
  jobId: string;
  geracaoId: string;
  usuarioId: string;
  vagaId: string;
  codigo: string;
  tentativas: number;
}

export async function gravarEventoSaida(
  tx: Prisma.TransactionClient,
  nome: NomeEvento,
  payload: CurriculoGerado | CurriculoFalhou,
  correlacaoId: string,
): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    insert into eventos_saida (id, nome, payload, correlacao_id, ocorrido_em)
    values (${id}, ${nome}, ${JSON.stringify(payload)}::jsonb, ${correlacaoId}, now())`;
  return id;
}

interface EventoReservado {
  id: string;
  nome: string;
  payload: unknown;
  correlacao_id: string;
  ocorrido_em: Date;
}

export class PublicadorOutbox {
  private readonly logger: Logger;
  private conexao: ChannelModel | null = null;
  private canal: ConfirmChannel | null = null;
  private relogio: NodeJS.Timeout | null = null;
  private publicando = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly url: string,
    private readonly intervaloMs = 1000,
    escritor?: Escritor,
  ) {
    this.logger = new Logger('Outbox', escritor);
  }

  iniciar(): void {
    this.relogio = setInterval(() => void this.publicarPendentes(), this.intervaloMs);
    this.relogio.unref();
  }

  async parar(): Promise<void> {
    if (this.relogio) clearInterval(this.relogio);
    await this.descartar();
  }

  async publicarPendentes(): Promise<number> {
    if (this.publicando) return 0;
    this.publicando = true;
    try {
      const eventos = await this.reservar();
      if (!eventos.length) return 0;
      const canal = await this.canalPronto();
      let publicados = 0;
      for (const evento of eventos) {
        await this.publicar(canal, evento);
        await this.prisma.$executeRaw`
          update eventos_saida set publicado_em = now(), reservado_ate = null where id = ${evento.id}`;
        sinais().emitir({
          origem: 'worker:outbox',
          destino: 'rabbitmq:exchange:prdal.eventos',
          tipo: 'mensagem',
          rota: evento.nome,
          status: 'ok',
          correlacaoId: evento.correlacao_id,
        });
        publicados += 1;
      }
      return publicados;
    } catch (erro) {
      this.logger.warn('publicacao da outbox falhou; tenta de novo no proximo ciclo', { erro: (erro as Error).message });
      await this.descartar();
      return 0;
    } finally {
      this.publicando = false;
    }
  }

  private reservar(): Promise<EventoReservado[]> {
    return this.prisma.$queryRaw<EventoReservado[]>`
      update eventos_saida
         set reservado_ate = now() + make_interval(secs => ${RESERVA_S}), tentativas = tentativas + 1
       where id in (
         select id from eventos_saida
          where publicado_em is null and (reservado_ate is null or reservado_ate < now())
          order by ocorrido_em
          limit ${LOTE_PUBLICACAO}
          for update skip locked)
      returning id, nome, payload, correlacao_id, ocorrido_em`;
  }

  private publicar(canal: ConfirmChannel, evento: EventoReservado): Promise<void> {
    return new Promise((resolver, rejeitar) => {
      canal.publish(EXCHANGE_EVENTOS, evento.nome, Buffer.from(JSON.stringify(evento.payload)), {
        persistent: true,
        contentType: 'application/json',
        messageId: evento.id,
        headers: {
          mensagemId: evento.id,
          correlacaoId: evento.correlacao_id,
          ocorridoEm: new Date(evento.ocorrido_em).toISOString(),
        },
      }, (erro) => (erro ? rejeitar(new Error(`broker nao confirmou o evento: ${String(erro)}`)) : resolver()));
    });
  }

  private async canalPronto(): Promise<ConfirmChannel> {
    if (this.canal) return this.canal;
    const conexao = await connect(this.url);
    conexao.on('error', () => undefined);
    conexao.on('close', () => this.esquecer(conexao));
    const canal = await conexao.createConfirmChannel();
    canal.on('error', () => undefined);
    canal.on('close', () => this.esquecer(conexao));
    this.conexao = conexao;
    this.canal = canal;
    return canal;
  }

  private esquecer(conexao: ChannelModel): void {
    if (this.conexao !== conexao) return;
    this.conexao = null;
    this.canal = null;
  }

  private async descartar(): Promise<void> {
    const conexao = this.conexao;
    this.conexao = null;
    this.canal = null;
    await conexao?.close().catch(() => undefined);
  }
}

export class ConsumidorConversa {
  private readonly logger: Logger;
  private conexao: ChannelModel | null = null;
  private religar: NodeJS.Timeout | null = null;
  private parado = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly url: string,
    private readonly esperaReconexaoMs = 5000,
    escritor?: Escritor,
  ) {
    this.logger = new Logger('ConsumidorConversa', escritor);
  }

  async iniciar(): Promise<void> {
    try {
      const conexao = await connect(this.url);
      conexao.on('error', () => undefined);
      conexao.on('close', () => this.agendar());
      const canal = await conexao.createChannel();
      canal.on('error', (erro: Error) => this.logger.warn('canal do consumidor falhou', { erro: erro.message }));
      await canal.prefetch(1);
      await canal.consume(FILA_CONVERSA, (mensagem) => void this.tratar(canal, mensagem), { noAck: false });
      this.conexao = conexao;
      this.logger.log('consumidor da conversa iniciado', { fila: FILA_CONVERSA });
    } catch (erro) {
      this.logger.warn('consumidor da conversa sem broker; tenta de novo', { erro: (erro as Error).message });
      this.agendar();
    }
  }

  async parar(): Promise<void> {
    this.parado = true;
    if (this.religar) clearTimeout(this.religar);
    await this.conexao?.close().catch(() => undefined);
  }

  async processar(mensagemId: string, nome: string, payload: CurriculoGerado): Promise<boolean> {
    if (nome !== 'curriculo.gerado') return false;
    return this.prisma.$transaction(async (tx) => {
      const novas = await tx.$executeRaw`
        insert into mensagens_processadas (mensagem_id, consumidor) values (${mensagemId}, ${CONSUMIDOR_CONVERSA})
        on conflict do nothing`;
      if (novas === 0) return false;
      const curriculo = await tx.curriculo.findUnique({ where: { id: payload.curriculoId } });
      if (!curriculo) return true;
      const dados = dadosDaNarracao(curriculo.analiseInicial, curriculo.analiseFinal, curriculo.degradacao);
      if (!dados) return true;
      const persistido = {
        id: curriculo.id,
        vagaId: curriculo.vagaId,
        rotulo: curriculo.rotulo,
        score: curriculo.score,
        breakdown: curriculo.scoreBreakdown,
        analiseInicial: curriculo.analiseInicial,
        analiseFinal: curriculo.analiseFinal,
        degradacao: curriculo.degradacao,
      };
      await anexarConclusaoGeracaoNa(tx, payload.usuarioId, payload.geracaoId, persistido, narrar(dados), dados);
      return true;
    });
  }

  private async tratar(canal: Channel, mensagem: ConsumeMessage | null): Promise<void> {
    if (!mensagem) return this.agendar();
    const mensagemId = String(mensagem.properties.messageId ?? mensagem.properties.headers?.mensagemId ?? '');
    const correlacaoId = String(mensagem.properties.headers?.correlacaoId ?? mensagemId);
    try {
      const payload = JSON.parse(mensagem.content.toString('utf8')) as CurriculoGerado;
      const efeito = mensagemId ? await this.processar(mensagemId, mensagem.fields.routingKey, payload) : false;
      canal.ack(mensagem);
      sinais().emitir({
        origem: 'rabbitmq:fila:prdal.eventos.conversa',
        destino: 'worker:consumidor:conversa',
        tipo: 'mensagem',
        rota: mensagem.fields.routingKey,
        status: 'ok',
        correlacaoId,
      });
      this.logger.log('evento consumido', { mensagemId, evento: mensagem.fields.routingKey, efeito, requestId: correlacaoId });
    } catch (erro) {
      this.logger.warn('evento da conversa falhou; volta para a fila', { mensagemId, erro: (erro as Error).message });
      canal.nack(mensagem, false, true);
    }
  }

  private agendar(): void {
    if (this.parado || this.religar) return;
    this.conexao = null;
    this.religar = setTimeout(() => {
      this.religar = null;
      void this.iniciar();
    }, this.esperaReconexaoMs);
    this.religar.unref();
  }
}
