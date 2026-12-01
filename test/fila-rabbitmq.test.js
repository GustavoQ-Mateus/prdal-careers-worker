const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { FilaRabbitMq, esperaDaReconexao, recebimentosDe } = require('../dist/fila-rabbitmq');
const { modoFila } = require('../dist/fila');
const { RepositorioJobsPostgres } = require('../dist/jobs');
const { Worker } = require('../dist/worker');

const RABBIT = process.env.PRDAL_TESTE_RABBITMQ_URL;
const PG = process.env.PRDAL_TESTE_POSTGRES_URL;
const SEM_INFRA = (!RABBIT || !PG) && 'defina PRDAL_TESTE_RABBITMQ_URL e PRDAL_TESTE_POSTGRES_URL com servicos descartaveis';
const MAX_TENTATIVAS = 2;
const silencio = () => undefined;

async function ate(condicao, prazoMs = 30_000) {
  const limite = Date.now() + prazoMs;
  while (!(await condicao())) {
    if (Date.now() > limite) throw new Error('condicao nao atingida no prazo');
    await new Promise((resolver) => setTimeout(resolver, 100));
  }
}

async function topologia(t) {
  const { connect } = require('amqplib');
  const conexao = await connect(RABBIT);
  const canal = await conexao.createChannel();
  t.after(() => conexao.close());
  await canal.deleteQueue('prdal.jobs').catch(() => undefined);
  await canal.deleteQueue('prdal.jobs.dlq').catch(() => undefined);
  await canal.assertExchange('prdal.jobs', 'direct', { durable: true });
  await canal.assertExchange('prdal.jobs.dlx', 'direct', { durable: true });
  await canal.assertQueue('prdal.jobs', {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': MAX_TENTATIVAS,
      'x-dead-letter-exchange': 'prdal.jobs.dlx',
      'x-dead-letter-routing-key': 'prdal.jobs.dlq',
    },
  });
  await canal.assertQueue('prdal.jobs.dlq', { durable: true });
  await canal.bindQueue('prdal.jobs', 'prdal.jobs', 'prdal.jobs');
  await canal.bindQueue('prdal.jobs.dlq', 'prdal.jobs.dlx', 'prdal.jobs.dlq');
  return canal;
}

function banco(t) {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: PG });
  t.after(() => prisma.$disconnect());
  return prisma;
}

async function novoJob(prisma) {
  const usuario = await prisma.usuario.create({ data: { email: `fila-${randomUUID()}@exemplo.dev`, senhaHash: 'x' } });
  return prisma.job.create({ data: { tipo: 'extrair_keywords', usuarioId: usuario.id, referenciaId: randomUUID() } });
}

function iniciarWorker(t, fila, prisma, executor) {
  const worker = new Worker(fila, new RepositorioJobsPostgres(prisma), { extrair_keywords: executor }, {
    id: `teste-${randomUUID().slice(0, 8)}`,
    concorrencia: 1,
    leaseS: 10,
    esperaS: 1,
    maxTentativas: MAX_TENTATIVAS,
    varreduraIntervaloMs: 3_600_000,
    pendenteAntigoS: 3600,
    reenvioS: 3600,
    escritor: silencio,
  });
  worker.iniciar();
  t.after(async () => {
    await worker.parar(1000);
    await fila.encerrar();
  });
  return worker;
}

test('FILA_MODO ausente fica em sqs, rabbitmq e aceito e valor desconhecido impede a subida', () => {
  assert.equal(modoFila({}), 'sqs');
  assert.equal(modoFila({ FILA_MODO: 'rabbitmq' }), 'rabbitmq');
  assert.throws(() => modoFila({ FILA_MODO: 'kafka' }), /FILA_MODO invalido/);
  assert.throws(() => new FilaRabbitMq({ prefetch: 1 }, {}), /RABBITMQ_URL ausente/);
});

test('recebimentos vem do x-delivery-count do quorum e a reconexao cresce com teto e jitter', () => {
  assert.equal(recebimentosDe({ properties: { headers: {} } }), 1);
  assert.equal(recebimentosDe({ properties: { headers: { 'x-delivery-count': 2 } } }), 3);
  assert.equal(esperaDaReconexao(0, () => 0), 250);
  assert.equal(esperaDaReconexao(0, () => 1), 500);
  assert.equal(esperaDaReconexao(20, () => 1), 30_000);
});

test('broker fora deixa a fila sem prontidao sem derrubar o processo', async () => {
  const fila = new FilaRabbitMq({ prefetch: 1, escritor: silencio }, { RABBITMQ_URL: 'amqp://127.0.0.1:1' });

  await assert.rejects(() => fila.verificar());

  await fila.encerrar();
});

test('CA7: a mesma mensagem entregue duas vezes e processada uma vez so', { skip: SEM_INFRA }, async (t) => {
  const canal = await topologia(t);
  const prisma = banco(t);
  const job = await novoJob(prisma);
  const publicadora = new FilaRabbitMq({ prefetch: 1, escritor: silencio }, { RABBITMQ_URL: RABBIT });
  t.after(() => publicadora.encerrar());
  await publicadora.enviar({ jobId: job.id, tipo: job.tipo });
  await publicadora.enviar({ jobId: job.id, tipo: job.tipo });
  let execucoes = 0;

  iniciarWorker(t, new FilaRabbitMq({ prefetch: 1, escritor: silencio }, { RABBITMQ_URL: RABBIT }), prisma, {
    executar: async () => {
      execucoes += 1;
      return { keywords: 1 };
    },
  });
  await ate(async () => (await prisma.job.findUnique({ where: { id: job.id } })).status === 'CONCLUIDO');
  await ate(async () => (await canal.checkQueue('prdal.jobs')).messageCount === 0);
  await new Promise((resolver) => setTimeout(resolver, 1500));

  assert.equal(execucoes, 1);
  assert.equal((await canal.checkQueue('prdal.jobs')).messageCount, 0);
  assert.equal((await canal.checkQueue('prdal.jobs.dlq')).messageCount, 0);
});

test('CA6: job que falha em todas as tentativas termina na prdal.jobs.dlq e fica em erro', { skip: SEM_INFRA, timeout: 60_000 }, async (t) => {
  const canal = await topologia(t);
  const prisma = banco(t);
  const job = await novoJob(prisma);
  const publicadora = new FilaRabbitMq({ prefetch: 1, escritor: silencio }, { RABBITMQ_URL: RABBIT });
  t.after(() => publicadora.encerrar());
  await publicadora.enviar({ jobId: job.id, tipo: job.tipo });
  const esgotados = [];

  iniciarWorker(t, new FilaRabbitMq({ prefetch: 1, escritor: silencio }, { RABBITMQ_URL: RABBIT }), prisma, {
    executar: async () => {
      throw new Error('ai-service fora do ar');
    },
    aoEsgotar: async (_job, erro) => {
      esgotados.push(erro);
    },
  });
  await ate(async () => (await canal.checkQueue('prdal.jobs.dlq')).messageCount === 1, 45_000);

  const final = await prisma.job.findUnique({ where: { id: job.id } });
  assert.equal(final.status, 'ERRO');
  assert.equal(final.tentativas, MAX_TENTATIVAS);
  assert.deepEqual(esgotados, ['ai-service fora do ar']);
  assert.equal((await canal.checkQueue('prdal.jobs')).messageCount, 0);
  const morta = await canal.get('prdal.jobs.dlq', { noAck: true });
  assert.deepEqual(JSON.parse(morta.content.toString()), { jobId: job.id, tipo: 'extrair_keywords' });
  assert.equal(morta.properties.headers.correlacaoId, job.id);
  assert.ok(morta.properties.messageId);
});
