import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type { TipoJob } from '@prisma/client';

export interface MensagemJob {
  jobId: string;
  tipo: TipoJob;
}

export interface MensagemRecebida {
  corpo: string;
  recibo: string;
  recebimentos: number;
}

export interface Fila {
  enviar(mensagem: MensagemJob, atrasoS?: number): Promise<void>;
  receber(esperaS: number, visibilidadeS: number, sinal?: AbortSignal): Promise<MensagemRecebida[]>;
  apagar(recibo: string): Promise<void>;
  estender(recibo: string, segundos: number): Promise<void>;
  devolver(recibo: string, esperaS: number): Promise<void>;
  descartarParaMortas(recibo: string): Promise<void>;
  verificar(): Promise<void>;
}

export type ModoFila = 'sqs' | 'rabbitmq';

export function modoFila(env: Record<string, string | undefined> = process.env): ModoFila {
  const modo = env.FILA_MODO?.trim() || 'sqs';
  if (modo === 'sqs' || modo === 'rabbitmq') return modo;
  throw new Error(`FILA_MODO invalido: ${modo}; use sqs ou rabbitmq`);
}

export function lerMensagem(corpo: string): MensagemJob | null {
  try {
    const dados = JSON.parse(corpo) as Partial<MensagemJob>;
    return typeof dados.jobId === 'string' && typeof dados.tipo === 'string' ? { jobId: dados.jobId, tipo: dados.tipo } : null;
  } catch {
    return null;
  }
}

export function configuracaoSqs(env: Record<string, string | undefined> = process.env) {
  const url = env.SQS_FILA_JOBS_URL?.trim();
  if (!url) throw new Error('SQS_FILA_JOBS_URL ausente; defina a URL da fila de jobs');
  const endpoint = env.SQS_ENDPOINT?.trim() || undefined;
  return { url, endpoint, regiao: env.AWS_REGION?.trim() || 'us-east-1' };
}

export class FilaSqs implements Fila {
  private readonly cliente: SQSClient;
  private readonly url: string;

  constructor(env: Record<string, string | undefined> = process.env) {
    const { url, endpoint, regiao } = configuracaoSqs(env);
    this.url = url;
    this.cliente = new SQSClient({ region: regiao, ...(endpoint ? { endpoint } : {}) });
  }

  async enviar(mensagem: MensagemJob, atrasoS = 0): Promise<void> {
    await this.cliente.send(
      new SendMessageCommand({
        QueueUrl: this.url,
        MessageBody: JSON.stringify({ jobId: mensagem.jobId, tipo: mensagem.tipo }),
        ...(atrasoS > 0 ? { DelaySeconds: Math.min(atrasoS, 900) } : {}),
      }),
    );
  }

  async receber(esperaS: number, visibilidadeS: number, sinal?: AbortSignal): Promise<MensagemRecebida[]> {
    const resposta = await this.cliente.send(
      new ReceiveMessageCommand({
        QueueUrl: this.url,
        MaxNumberOfMessages: 1,
        WaitTimeSeconds: esperaS,
        VisibilityTimeout: visibilidadeS,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
      { abortSignal: sinal },
    );
    return (resposta.Messages ?? [])
      .filter((m) => m.ReceiptHandle)
      .map((m) => ({
        corpo: m.Body ?? '',
        recibo: m.ReceiptHandle!,
        recebimentos: Number(m.Attributes?.ApproximateReceiveCount ?? 1),
      }));
  }

  async apagar(recibo: string): Promise<void> {
    await this.cliente.send(new DeleteMessageCommand({ QueueUrl: this.url, ReceiptHandle: recibo }));
  }

  async estender(recibo: string, segundos: number): Promise<void> {
    await this.mudarVisibilidade(recibo, segundos);
  }

  async devolver(recibo: string, esperaS: number): Promise<void> {
    await this.mudarVisibilidade(recibo, esperaS);
  }

  async descartarParaMortas(recibo: string): Promise<void> {
    await this.mudarVisibilidade(recibo, 0);
  }

  private async mudarVisibilidade(recibo: string, segundos: number): Promise<void> {
    await this.cliente.send(new ChangeMessageVisibilityCommand({ QueueUrl: this.url, ReceiptHandle: recibo, VisibilityTimeout: segundos }));
  }

  async verificar(): Promise<void> {
    await this.cliente.send(new GetQueueAttributesCommand({ QueueUrl: this.url, AttributeNames: ['QueueArn'] }));
  }
}
