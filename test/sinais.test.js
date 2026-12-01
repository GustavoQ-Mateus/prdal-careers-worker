const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { EmissorSinais, noDoServico, usarEmissor, idExecutor } = require('../dist/sinais');
const { postar, circuitoDe } = require('../dist/clientes');
const { comRequestId } = require('../dist/contexto');
const { Worker } = require('../dist/worker');
const { FilaMemoria } = require('./helpers/fila-memoria');
const { JobsMemoria } = require('./helpers/jobs-memoria');

function emissorFalso() {
  const emitidos = [];
  usarEmissor({ emitir: (sinal) => emitidos.push(sinal) });
  return emitidos;
}

function servidor(t, responder) {
  const recebidos = [];
  return new Promise((resolver) => {
    const srv = http.createServer((req, res) => {
      recebidos.push(req.headers);
      req.resume();
      req.on('end', () => responder(res));
    });
    srv.listen(0, '127.0.0.1', () => {
      t.after(() => srv.close());
      resolver({ recebidos, base: `http://127.0.0.1:${srv.address().port}` });
    });
  });
}

async function ate(condicao, ms = 3000) {
  const limite = Date.now() + ms;
  while (!condicao()) {
    if (Date.now() > limite) throw new Error('condicao nao atingida');
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('ids de no do grafo seguem a topologia do web', () => {
  assert.equal(noDoServico('ai-service', '/geracao/rascunho'), 'ai-service:geracao');
  assert.equal(noDoServico('ai-service', '/keywords'), 'ai-service:keywords');
  assert.equal(noDoServico('ai-service', '/embeddings/documentos'), 'ai-service:rag');
  assert.equal(noDoServico('doc-service', '/render/pdf'), 'doc-service:pdf');
  assert.equal(noDoServico('doc-service', '/render/docx'), 'doc-service:docx');
  assert.equal(idExecutor('gerar_curriculo'), 'worker:executor:gerar_curriculo');
});

test('sem DEMO_GRAFO=1 o emissor nao faz nada nem tenta conectar', () => {
  const emissor = new EmissorSinais({ RABBITMQ_URL: 'amqp://127.0.0.1:1' });

  assert.equal(emissor.ligado, false);
  emissor.emitir({ origem: 'worker', destino: 'ai-service', tipo: 'http' });
});

test('com o broker fora o emissor nao bloqueia nem lanca', () => {
  const emissor = new EmissorSinais({ DEMO_GRAFO: '1', RABBITMQ_URL: 'amqp://127.0.0.1:1' });
  const inicio = Date.now();

  for (let i = 0; i < 100; i++) emissor.emitir({ origem: 'worker', destino: 'ai-service', tipo: 'http' });

  assert.ok(Date.now() - inicio < 100);
});

test('chamada ao servico leva x-correlacao-id e x-prdal-origem e acende o sinal', async (t) => {
  const emitidos = emissorFalso();
  const { recebidos, base } = await servidor(t, (res) => res.end('{"ok":true}'));

  await comRequestId('corr-1', () => postar('ai-service', `${base}/geracao/rascunho`, {}, { env: {}, timeoutMs: 2000 }));

  assert.equal(recebidos[0]['x-correlacao-id'], 'corr-1');
  assert.equal(recebidos[0]['x-prdal-origem'], 'worker');
  assert.equal(emitidos[0].origem, 'worker');
  assert.equal(emitidos[0].destino, 'ai-service:geracao');
  assert.equal(emitidos[0].status, 200);
});

test('falhas seguidas abrem o circuito e a chamada seguinte nem chega ao servico', async (t) => {
  const emitidos = emissorFalso();
  const { recebidos, base } = await servidor(t, (res) => {
    res.statusCode = 503;
    res.end('{"detail":"subindo"}');
  });
  const env = { CIRCUITO_LIMITE_FALHAS: '2', CIRCUITO_ABERTO_MS: '60000' };
  const chamar = () => postar('doc-service', `${base}/render/pdf`, {}, { env, timeoutMs: 2000 });

  await assert.rejects(chamar);
  await assert.rejects(chamar);
  await assert.rejects(chamar, /circuito aberto/);

  assert.equal(recebidos.length, 2);
  assert.equal(emitidos.at(-1).status, 'circuito_aberto');
  circuitoDe('doc-service').abertoAte = 0;
  circuitoDe('doc-service').falhas = 0;
});

test('o job acende fila, executor e conclusao com o mesmo correlacaoId', async () => {
  const emitidos = emissorFalso();
  const fila = new FilaMemoria();
  const jobs = new JobsMemoria();
  jobs.criar({ id: 'j1', tipo: 'extrair_keywords', requestId: 'corr-job' });
  await fila.enviar({ jobId: 'j1', tipo: 'extrair_keywords' });
  const worker = new Worker(fila, jobs, { extrair_keywords: { executar: async () => ({}) } }, {
    id: 'w1', concorrencia: 1, leaseS: 60, esperaS: 0, maxTentativas: 3, varreduraIntervaloMs: 60_000,
    pendenteAntigoS: 30, reenvioS: 600, esperaAposErroMs: 5, escritor: () => {},
  });

  worker.iniciar();
  await ate(() => jobs.jobs.get('j1').status === 'CONCLUIDO');
  await worker.parar(100);

  const doJob = emitidos.filter((s) => s.job?.id === 'j1');
  assert.deepEqual(doJob.map((s) => [s.origem, s.destino, s.job.estado]), [
    ['rabbitmq:fila:prdal.jobs', 'worker:executor:extrair_keywords', 'executando'],
    ['worker:executor:extrair_keywords', 'postgres', 'concluido'],
  ]);
  assert.ok(doJob.every((s) => s.correlacaoId === 'corr-job'));
});

test('job que esgota as tentativas acende a ida para a dlq', async () => {
  const emitidos = emissorFalso();
  const fila = new FilaMemoria();
  const jobs = new JobsMemoria();
  jobs.criar({ id: 'j2', tipo: 'extrair_keywords', tentativas: 2 });
  await fila.enviar({ jobId: 'j2', tipo: 'extrair_keywords' });
  const worker = new Worker(fila, jobs, { extrair_keywords: { executar: async () => { throw new Error('fora'); } } }, {
    id: 'w1', concorrencia: 1, leaseS: 60, esperaS: 0, maxTentativas: 3, varreduraIntervaloMs: 60_000,
    pendenteAntigoS: 30, reenvioS: 600, esperaAposErroMs: 5, escritor: () => {},
  });

  worker.iniciar();
  await ate(() => jobs.jobs.get('j2').status === 'ERRO');
  await worker.parar(100);

  const dlq = emitidos.find((s) => s.destino === 'rabbitmq:fila:prdal.jobs.dlq');
  assert.equal(dlq.status, 'dlq');
  assert.equal(dlq.job.estado, 'falhou');
});
