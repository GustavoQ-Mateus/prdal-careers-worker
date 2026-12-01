import { AsyncLocalStorage } from 'node:async_hooks';

export const HEADER_REQUEST_ID = 'X-Request-Id';
export const HEADER_CORRELACAO_ID = 'x-correlacao-id';
export const HEADER_ORIGEM = 'x-prdal-origem';
const ORIGEM_WORKER = 'worker';

const armazenamento = new AsyncLocalStorage<{ requestId: string }>();

export function requestIdAtual(): string | undefined {
  return armazenamento.getStore()?.requestId;
}

export function comRequestId<T>(requestId: string, executar: () => T): T {
  return armazenamento.run({ requestId }, executar);
}

export function cabecalhoRequestId(): Record<string, string> {
  const requestId = requestIdAtual();
  const origem = { [HEADER_ORIGEM]: ORIGEM_WORKER };
  return requestId ? { ...origem, [HEADER_REQUEST_ID]: requestId, [HEADER_CORRELACAO_ID]: requestId } : origem;
}
