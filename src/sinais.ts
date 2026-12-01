import { connect, type Channel, type ChannelModel } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { requestIdAtual } from './contexto';

export const EXCHANGE_SINAIS = 'prdal.demo.sinais';
export const NO_FILA_JOBS = 'rabbitmq:fila:prdal.jobs';
export const NO_DLQ_JOBS = 'rabbitmq:fila:prdal.jobs.dlq';

const VALIDADE_SINAL_MS = 10_000;
const PAUSA_APOS_FALHA_MS = 5_000;

export type TipoSinal = 'http' | 'mensagem' | 'llm' | 'interno';
export type StatusSinal = number | 'ok' | 'erro' | 'dlq' | 'circuito_aberto';
export type EstadoJob = 'na_fila' | 'executando' | 'concluido' | 'falhou';
export type JobSinal = { id: string; tipo: string; estado: EstadoJob; etapa?: number; totalEtapas?: number };

export interface NovoSinal {
  origem: string;
  destino: string;
  tipo: TipoSinal;
  rota?: string;
  status?: StatusSinal;
  duracaoMs?: number;
  job?: JobSinal;
  correlacaoId?: string;
}

type Env = Record<string, string | undefined>;

export function idExecutor(tipoJob: string): string {
  return `worker:executor:${tipoJob}`;
}

const ETAPAS_AI: [RegExp, string][] = [
  [/^\/geracao\//, 'ai-service:geracao'],
  [/^\/keywords/, 'ai-service:keywords'],
  [/^\/classify/, 'ai-service:classificacao'],
  [/^\/analisar-ats/, 'ai-service:analise-ats'],
  [/^\/score/, 'ai-service:score'],
  [/^\/(embeddings|rag)\//, 'ai-service:rag'],
  [/^\/reduzir-curriculo/, 'ai-service:geracao'],
];

export function noDoServico(servico: string, caminho: string): string {
  if (servico === 'doc-service') {
    if (caminho.endsWith('/pdf')) return 'doc-service:pdf';
    if (caminho.endsWith('/docx')) return 'doc-service:docx';
    return 'doc-service';
  }
  if (servico === 'ai-service') return ETAPAS_AI.find(([padrao]) => padrao.test(caminho))?.[1] ?? 'ai-service';
  return servico;
}

export class EmissorSinais {
  private canal: Channel | null = null;
  private conexao: ChannelModel | null = null;
  private conectando = false;
  private proximaTentativa = 0;

  constructor(private readonly env: Env = process.env, private readonly agora: () => number = Date.now) {}

  get ligado(): boolean {
    return this.env.DEMO_GRAFO === '1' && Boolean(this.env.RABBITMQ_URL?.trim());
  }

  preparar(): void {
    if (this.ligado) this.conectarEmSegundoPlano();
  }

  emitir(novo: NovoSinal): void {
    if (!this.ligado) return;
    const canal = this.canal;
    if (!canal) {
      this.conectarEmSegundoPlano();
      return;
    }
    try {
      canal.publish(EXCHANGE_SINAIS, '', Buffer.from(JSON.stringify(montarSinal(novo))), {
        persistent: false,
        expiration: String(VALIDADE_SINAL_MS),
        contentType: 'application/json',
      });
    } catch {
      this.descartarCanal();
    }
  }

  async encerrar(): Promise<void> {
    const conexao = this.conexao;
    this.descartarCanal();
    await conexao?.close().catch(() => undefined);
  }

  private conectarEmSegundoPlano(): void {
    if (this.conectando || this.agora() < this.proximaTentativa) return;
    this.conectando = true;
    void this.conectar().finally(() => {
      this.conectando = false;
    });
  }

  private async conectar(): Promise<void> {
    try {
      const conexao = await connect(this.env.RABBITMQ_URL!.trim());
      conexao.on('error', () => undefined);
      conexao.on('close', () => this.descartarCanal());
      const canal = await conexao.createChannel();
      canal.on('error', () => undefined);
      canal.on('close', () => this.descartarCanal());
      this.conexao = conexao;
      this.canal = canal;
    } catch {
      this.proximaTentativa = this.agora() + PAUSA_APOS_FALHA_MS;
    }
  }

  private descartarCanal(): void {
    this.canal = null;
    this.conexao = null;
  }
}

export function montarSinal(novo: NovoSinal, agora = new Date()) {
  return {
    ...novo,
    id: randomUUID(),
    ocorridoEm: agora.toISOString(),
    correlacaoId: novo.correlacaoId ?? requestIdAtual() ?? randomUUID(),
  };
}

let emissorPadrao: EmissorSinais | null = null;

export function sinais(): EmissorSinais {
  emissorPadrao ??= new EmissorSinais();
  return emissorPadrao;
}

export function usarEmissor(emissor: EmissorSinais): void {
  emissorPadrao = emissor;
}
