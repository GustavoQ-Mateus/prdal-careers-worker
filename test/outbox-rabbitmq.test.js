const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { ConsumidorConversa, PublicadorOutbox, gravarEventoSaida } = require('../dist/outbox');

const RABBIT = process.env.PRDAL_TESTE_RABBITMQ_URL;
const PG = process.env.PRDAL_TESTE_POSTGRES_URL;
const SEM_INFRA = (!RABBIT || !PG) && 'defina PRDAL_TESTE_RABBITMQ_URL e PRDAL_TESTE_POSTGRES_URL com servicos descartaveis';
const silencio = () => undefined;
const analise = { score: 70, keywordsEncontradas: ['SQL'], keywordsCriticasAusentes: [], pontosEliminatorios: [], veredicto: 'ok', breakdown: {} };

async function ate(condicao, prazoMs = 15_000) {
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
  for (const fila of ['prdal.eventos.conversa', 'prdal.eventos.webhook']) await canal.deleteQueue(fila).catch(() => undefined);
  await canal.assertExchange('prdal.eventos', 'topic', { durable: true });
  for (const fila of ['prdal.eventos.conversa', 'prdal.eventos.webhook']) {
    await canal.assertQueue(fila, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    await canal.bindQueue(fila, 'prdal.eventos', 'curriculo.gerado');
  }
  return canal;
}

async function cenario(prisma) {
  const usuario = await prisma.usuario.create({ data: { email: `outbox-${randomUUID()}@exemplo.dev`, senhaHash: 'x' } });
  const vaga = await prisma.vaga.create({ data: { usuarioId: usuario.id, titulo: 'Analista', empresa: 'Acme', descricao: 'SQL', keywords: [] } });
  const geracaoId = randomUUID();
  const curriculo = await prisma.curriculo.create({
    data: { vagaId: vaga.id, rotulo: 'Acme', markdown: '# Pessoa', score: 81, scoreBreakdown: {}, analiseInicial: analise, analiseFinal: { ...analise, score: 81 } },
  });
  const conversa = await prisma.copilotoConversa.create({ data: { usuarioId: usuario.id, modo: 'assistido', oportunidadeId: vaga.id, totalMensagens: 1 } });
  await prisma.copilotoMensagem.create({
    data: { conversaId: conversa.id, ordem: 0, papel: 'tool', tool: 'gerar_curriculo', conteudo: '{}', dados: { resultado: { jobId: geracaoId } } },
  });
  const payload = { jobId: randomUUID(), geracaoId, usuarioId: usuario.id, vagaId: vaga.id, curriculoId: curriculo.id, scoreInicial: 70, scoreFinal: 81 };
  return { conversa, payload };
}

test('CA8: o evento gravado sai pela outbox, chega as duas filas e a conversa registra uma vez so, mesmo entregue duas vezes', { skip: SEM_INFRA, timeout: 60_000 }, async (t) => {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: PG });
  t.after(() => prisma.$disconnect());
  const canal = await topologia(t);
  const { conversa, payload } = await cenario(prisma);
  const mensagemId = await prisma.$transaction((tx) => gravarEventoSaida(tx, 'curriculo.gerado', payload, 'corr-outbox'));
  const publicador = new PublicadorOutbox(prisma, RABBIT, 1000, silencio);
  t.after(() => publicador.parar());

  assert.equal(await publicador.publicarPendentes(), 1);
  assert.equal(await publicador.publicarPendentes(), 0);
  await ate(async () => (await canal.checkQueue('prdal.eventos.webhook')).messageCount === 1);
  assert.equal((await canal.checkQueue('prdal.eventos.conversa')).messageCount, 1);
  const linha = await prisma.$queryRaw`select publicado_em from eventos_saida where id = ${mensagemId}`;
  assert.ok(linha[0].publicado_em);

  const consumidor = new ConsumidorConversa(prisma, RABBIT, 1000, silencio);
  t.after(() => consumidor.parar());
  await consumidor.iniciar();
  await ate(async () => (await canal.checkQueue('prdal.eventos.conversa')).messageCount === 0);
  await ate(async () => (await prisma.copilotoMensagem.count({ where: { conversaId: conversa.id } })) === 4);
  canal.publish('prdal.eventos', 'curriculo.gerado', Buffer.from(JSON.stringify(payload)), {
    messageId: mensagemId,
    headers: { mensagemId, correlacaoId: 'corr-outbox' },
  });
  await ate(async () => (await canal.checkQueue('prdal.eventos.conversa')).messageCount === 0);
  await new Promise((resolver) => setTimeout(resolver, 500));

  assert.equal(await prisma.copilotoMensagem.count({ where: { conversaId: conversa.id } }), 4);
  const processadas = await prisma.$queryRaw`select consumidor from mensagens_processadas where mensagem_id = ${mensagemId}`;
  assert.deepEqual(processadas.map((p) => p.consumidor), ['conversa']);
  assert.equal((await canal.checkQueue('prdal.eventos.webhook')).messageCount, 2);
});

test('broker fora nao derruba o publicador e o evento continua pendente', { skip: !PG && 'defina PRDAL_TESTE_POSTGRES_URL', timeout: 30_000 }, async (t) => {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: PG });
  t.after(() => prisma.$disconnect());
  const id = await prisma.$transaction((tx) => gravarEventoSaida(tx, 'curriculo.falhou', { jobId: 'j', geracaoId: 'g', usuarioId: 'u', vagaId: 'v', codigo: 'geracao_falhou', tentativas: 3 }, 'corr'));
  const publicador = new PublicadorOutbox(prisma, 'amqp://127.0.0.1:1', 1000, silencio);

  assert.equal(await publicador.publicarPendentes(), 0);

  const linha = await prisma.$queryRaw`select publicado_em, tentativas from eventos_saida where id = ${id}`;
  assert.equal(linha[0].publicado_em, null);
  assert.equal(linha[0].tentativas, 1);
  await prisma.$executeRaw`delete from eventos_saida where id = ${id}`;
});
