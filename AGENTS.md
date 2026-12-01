# PRDAL Careers | worker, regras de desenvolvimento

O PRDAL Careers gera currículos otimizados para ATS por vaga, mede score explicável e acompanha candidaturas, para quem procura emprego. Este repositório é o worker, consumidor de jobs que gera currículos, exporta, exclui conta e envia lembretes. Projeto open source de portfólio, licença a definir pelo autor.

Este arquivo vale para qualquer agente de IA e para qualquer pessoa que contribua. Ele é a base comum dos projetos do autor. Cada projeto preenche os campos entre `< >`, apaga as seções de linguagem que não usa e acrescenta só o que for próprio dele.

Fontes da verdade, nesta ordem:
1. Critérios de aceite da spec aprovada em `prdal-careers-infra/docs/specs/`.
2. ADRs aceitas em `prdal-careers-infra/docs/adr/`, a partir da 0041. As ADRs 0001 a 0040 e as specs até a v1.9.9 continuam válidas e ficam no monorepo arquivado `prdal-careers`.
3. Contratos no repositório `prdal-careers-contracts`: OpenAPI de cada serviço e AsyncAPI das mensagens.
4. Este arquivo.
5. O estilo já presente no código.

## 1. Como a IA trabalha aqui
- O autor é o desenvolvedor do projeto. A IA propõe, executa e revisa, mas quem decide escopo, arquitetura e trade-offs é o autor. Decisão relevante vira ADR aprovada por ele antes do código.
- Leia a spec ativa, as ADRs e o contrato antes de mexer em qualquer coisa. Sem spec aprovada, não há código.
- Pedido ambíguo, ou que contradiz a spec, o código ou uma ADR, para e pergunta. Nunca escolha sozinho e siga.
- Mudança não trivial começa com um plano curto: arquivos afetados, abordagem e como vai ser verificada.
- Faça só o que a spec pede. Nada de refatoração oportunista, generalização para o futuro, camada extra, configuração que ninguém pediu nem dependência nova sem justificativa na spec.
- Mudanças pequenas e revisáveis, uma unidade lógica por commit.
- Não invente API, flag, pacote ou comportamento de biblioteca. Confirme na documentação da versão em uso.
- Nunca declare pronto o que não foi verificado. Mostre a evidência, como a saída dos testes, o comando rodado ou o print da tela. O que não deu para verificar é dito explicitamente.
- Interface só é dada como pronta depois de vista no navegador, nos temas claro e escuro, e no aparelho real quando for mobile.
- Não leia, não imprima e não copie segredos, `.env`, chaves ou tokens.
- Não altere README, contrato, schema, pipeline de CI nem este arquivo sem pedido explícito. Encontrou algo desatualizado, avise.
- O PRDAL é um polyrepo. A sessão na pasta que contém todos os repositórios é a orquestradora. Ela escreve specs, prompts de fatia e revisa diffs, sem implementar. Cada sessão implementadora mexe só no seu escopo, numa worktree própria. Handoffs, prompts e relatórios ficam fora dos repositórios públicos, conforme a ADR 0041.

## 2. Spec-Driven Development
No PRDAL, `docs/` mora no `prdal-careers-infra`, conforme a ADR 0041, e os contratos moram no `prdal-careers-contracts`. Estrutura de `docs/`:

| Caminho | Conteúdo |
|---|---|
| `docs/produto/` | Visão, problema, público, escopo do MVP e o que fica fora, histórias com critérios de aceite, glossário do domínio |
| `docs/arquitetura/` | C4 de contexto, contêineres e componentes, modelo de dados, requisitos não funcionais com números, fluxos e sequências |
| `docs/adr/` | `NNNN-titulo.md`, com contexto, decisão, alternativas descartadas e consequências |
| `docs/specs/` | `spec-vX.Y.Z.md`, uma por versão |
| `docs/contratos/` | OpenAPI para HTTP, AsyncAPI para eventos e `.proto` para gRPC |
| `docs/seguranca/` | Modelo de ameaças STRIDE e checklist do OWASP ASVS |
| `docs/operacao/` | Runbook, SLOs e procedimento de subir e derrubar a nuvem |

Regras:
- Fluxo da spec: `Status: Draft`, o autor aprova e passa para `Aprovada`, vem o código, e ela fecha como `Entregue` com changelog e o resultado da verificação de cada critério.
- SemVer: MAJOR quebra contrato ou arquitetura, MINOR adiciona escopo compatível, PATCH corrige detalhe. Cada versão é um arquivo novo. Spec entregue nunca é reescrita.
- Critérios de aceite são dominantes. Código que diverge da spec é corrigido, ou a spec ganha versão nova antes. Nunca o contrário em silêncio.
- Toda spec traz, na medida do que ela toca: critérios de aceite testáveis, impacto em contrato e schema, impacto em segurança, o que observar em produção e como verificar.
- Contrato primeiro. Mudou rota, evento ou mensagem, muda o arquivo em `docs/contratos/` na mesma spec, antes do código. Tipos e clientes são gerados a partir do contrato sempre que a stack permitir.
- ADR aceita trava a decisão. Mudar exige ADR nova que substitua a anterior.

## 3. Arquitetura
- O estilo do projeto são serviços por contexto, um repositório por unidade, com portas e adaptadores na borda, como a porta `Fila` da ADR 0042. As decisões estão nas ADRs 0001 a 0040, no monorepo arquivado, e a partir da 0041 no `prdal-careers-infra`.
- Regra de dependência: o domínio não conhece framework, banco, fila, HTTP nem nuvem. Quem conhece tecnologia é a borda, por meio de portas e adaptadores.
- DDD tático só onde há regra de negócio de verdade. Agregados protegem invariantes, entidades têm identidade, objetos de valor são imutáveis e eventos de domínio contam o que aconteceu. Módulo que é só cadastro fica simples, sem cerimônia.
- CQRS, Event Sourcing, Saga e mensageria entram quando o problema pede e uma ADR justifica. Padrão sem necessidade é o canhão para matar formiga.
- Os contextos delimitados e a linguagem do domínio estão em `docs/produto/glossario.md`. Nomes de classes, tabelas, eventos e rotas vêm do glossário.
- Contexto conversa com contexto por evento ou por interface pública. Nunca lendo a tabela do outro.
- Estrutura de pastas por funcionalidade ou contexto, não por tipo técnico.
- As regras de dependência são verificadas por teste de arquitetura no CI.

## 4. Código
- KISS e YAGNI acima de tudo. Resolva o problema atual, nunca o hipotético.
- Clean Code e SOLID na medida da necessidade.
- Sem comentários e sem docstrings. Nomes claros explicam o código, e trecho que pediria comentário vira função com nome. Exceções: comentário curto para algo genuinamente não óbvio, e anotações que geram documentação de API.
- Exceção da ADR 0041: código, nomes, testes e mensagens de log continuam em português até uma refatoração completa futura, que terá ADR própria. Código novo segue a nomenclatura em português já presente no módulo.
- Retorno antecipado em vez de `if` aninhado, no máximo dois níveis.
- Funções curtas com uma responsabilidade.
- Sem número mágico. Limite de regra vem de constante com nome ou de configuração.
- Nomes descritivos, sem abreviação.
- Ordem dos membros: constantes, campos, construtor, propriedades, métodos públicos, métodos privados.
- Linha até cerca de 120 colunas. Passou disso, um argumento por linha.
- Sem linha em branco entre declarações do mesmo tipo em sequência. Linha em branco só separa blocos diferentes.
- Não alinhe colunas com espaços extras. Um espaço só entre os elementos, exceto o que o formatador alinha sozinho.
- Nunca use travessão em nada gerado, seja código, documento, commit ou texto de interface.
- Siga o estilo já presente no módulo. Não reformate código existente sem pedido.
- Erro é tratado onde há o que fazer com ele. Nunca engolir exceção nem fazer `catch` genérico sem relançar ou registrar.

## 5. Back-end e APIs
- REST com recursos no plural, verbos HTTP corretos e status codes corretos.
- Erros no formato Problem Details da RFC 9457, com um `code` estável. O cliente decide pelo `code`, nunca pela mensagem.
- Validação de entrada na borda, com schema. O domínio recebe dado já válido e continua garantindo as próprias invariantes.
- Operação que cria recurso, move dinheiro ou dispara efeito externo aceita `Idempotency-Key`.
- Listagem paginada por cursor, com limite máximo.
- Versão da API na rota. Mudança incompatível é MAJOR na spec.
- Toda chamada externa tem timeout. Retentativa só em operação idempotente, com backoff exponencial e jitter, e circuit breaker para dependência instável.
- Evento publicado junto com a mudança no banco usa o padrão outbox. Consumidor é idempotente e mensagem que falha repetidamente vai para a fila de mensagens mortas.
- Configuração por variável de ambiente, validada na subida. A aplicação não sobe com configuração inválida.
- Assíncrono de ponta a ponta no caminho de I/O. Tarefa em segundo plano tem dono e cancelamento explícito.

## 6. Banco de dados
- Schema muda só por migration nova e versionada. Migration aplicada nunca é editada.
- Tabelas e colunas em `snake_case`, tabelas no plural.
- Integridade no banco: chave primária, chave estrangeira, `not null`, `unique` e `check` onde a regra existe.
- Índice só com consulta que justifique, e consulta pesada com o plano de execução documentado na spec.
- Consultas sempre parametrizadas, sem `select *`, uma coluna por linha.
- SQL com palavras-chave em minúsculo e scripts idempotentes.
- Transações curtas. Nada de chamada de rede dentro de transação.
- Dinheiro em decimal ou em centavos inteiros, nunca em ponto flutuante. Data e hora em UTC com fuso.
- Dado pessoal identificado no modelo de dados, com regra de retenção e exclusão.
- Seed só para desenvolvimento e demonstração, atrás de flag.

## 7. Segurança
- Seguro por padrão. Recurso de demonstração, como CORS aberto, simulador ou usuário semeado, fica atrás de flag desligada.
- Autenticação por OIDC. Senha nunca é guardada pelo sistema.
- Autorização checada no servidor em cada operação e em cada recurso, negando por padrão. Esconder botão na tela não é autorização.
- Sessão do navegador em cookie `HttpOnly`, `Secure` e `SameSite`, com proteção contra CSRF.
- Headers de segurança, CORS restrito às origens conhecidas e rate limiting nas rotas públicas.
- Segredos só em variável de ambiente local ou no gerenciador de segredos da nuvem. Nunca no repositório, em log, em mensagem de erro ou em imagem Docker. Configuração de dev só em `.env.example`.
- Privilégio mínimo em IAM, em usuário de banco e em token de CI. CI autentica na nuvem por OIDC, sem chave de longa duração.
- Upload com tipo e tamanho validados, guardado fora do servidor de aplicação e servido por URL assinada com prazo.
- Log sem segredo e sem dado pessoal.
- LGPD: só o dado necessário, com exportação e exclusão quando houver dado pessoal.
- Mudou a superfície de ataque, atualiza o modelo de ameaças na mesma spec.
- Dependências com versão fixada e lockfile commitado, atualizadas pelo Renovate.

## 8. Testes
- Mudança de comportamento vem com teste. Bug corrigido vem com o teste que o reproduz.
- Pirâmide: muitos testes de unidade no domínio, integração com Testcontainers contra o banco e a fila reais, poucos testes ponta a ponta no fluxo crítico.
- TDD no domínio.
- Nome do teste no formato cenário e resultado, um comportamento por teste, com preparação, ação e verificação separadas por linha em branco.
- Não use mock no que não é seu. Integração com terceiro é testada pela porta, com um falso controlado.
- Testes de contrato entre serviços.
- Teste instável é bug. Corrige ou remove, nunca ignora.
- Cobertura é sinal, não meta. Teste de mutação no domínio mede se os testes pegam erro de verdade.
- Dados de teste sintéticos, gerados no próprio teste. Nunca dado real de pessoa.

## 9. Observabilidade e operação
- OpenTelemetry para logs, métricas e traces, com o id do trace em todo log.
- Logs estruturados em JSON, com nível correto e sem ruído.
- Métricas de taxa, erro e duração em toda rota e consumidor, e métricas de negócio onde fizer sentido.
- Health check de vida e de prontidão separados.
- Desligamento gracioso, terminando o trabalho em andamento.
- SLO definido para o fluxo principal, com alerta.
- Runbook em `docs/operacao/` para cada alerta.

## 10. Front-end
- Componente funcional, um por arquivo, TypeScript estrito, sem `any`.
- Dados e chamadas de API em hooks ou módulos de dados, fora do JSX. Tipos do cliente gerados a partir do contrato.
- Todo estado de tela tratado: carregando, vazio, erro e sucesso.
- Acessibilidade WCAG 2.2 AA: navegação por teclado, foco visível, contraste e rótulos. Cor nunca é o único sinal de estado.
- Tokens de design em variáveis CSS. Nada de cor ou espaçamento solto.
- Texto de interface fala a língua de quem usa, não a da arquitetura.
- Sem cara de gerado por IA: sem gradiente roxo, glassmorphism decorativo, grade de cards genérica, emoji como ícone ou texto de marketing vazio. Cada elemento visual tem função.

## 11. Infraestrutura e nuvem
- Toda a nuvem em Terraform, com módulos, estado remoto, `plan` revisado no PR e tags de projeto em todos os recursos.
- A nuvem sobe com `apply` só para demonstrar ou gravar e desce com `destroy` logo depois. Nada fica rodando. Alerta de orçamento configurado na conta.
- Desenvolvimento local sobe com um comando, por Docker Compose, com emuladores da nuvem como LocalStack e Azurite.
- Imagens Docker multi-stage, usuário não root e imagem base com versão fixada.
- Imagens publicadas com SBOM e assinatura.

## 12. Git e entrega
O mesmo rigor vale para projeto público e privado.

- `main` é a linha estável e protegida. Cada spec tem sua branch `feature/<nome-curto>` criada a partir de `origin/main`, com PR para `main`. Correção urgente usa `fix/<nome-curto>`. Nunca commit direto na `main` e nunca force push.
- Todo trabalho entra por PR, mesmo com uma pessoa só no projeto. O PR é o registro do que mudou, por que mudou e como foi verificado.
- Merge só por squash, com o título do PR em Conventional Commits. A branch é apagada depois do merge.
- CI obrigatório no PR: build, lint, formatação, testes de unidade e de integração, teste de arquitetura, CodeQL, gitleaks e Trivy. Falhou um, não faz merge.
- Proteção da `main` configurada com `scripts/configurar-repo.sh <dono>/<repositorio>`, que exige PR, checks verdes, conversas resolvidas e histórico linear, e proíbe force push e apagar a branch.
- O corpo do PR segue `.github/pull_request_template.md`, com a spec, a descrição, o que foi feito e a verificação de cada critério de aceite.
- Dependências atualizadas pelo Renovate, com `renovate.json` na raiz. Atualização menor vem agrupada toda segunda, major vem em PR próprio e alerta de vulnerabilidade vem na hora. PR do Renovate passa pelo mesmo CI e é revisado como qualquer outro.
- Spec entregue gera tag `vX.Y.Z` no merge, changelog e release no GitHub.
- Conta do GitHub: `GustavoQ-Mateus`. Confira com `gh auth status` antes de push ou PR, porque a máquina tem uma segunda conta logada.

## 13. Commits
- Conventional Commits em uma linha: `tipo(escopo): descrição`.
- Tipos: feat, fix, refactor, test, docs, chore, build, ci, perf.
- Escopos: fila, executores, jobs, clientes, lembretes, rag, saude, dominio.
- Descrição no imperativo, minúscula e sem ponto final.
- Um commit por unidade lógica de mudança.
- Nunca incluir `Co-Authored-By` de IA, a linha "Generated with" nem qualquer referência a Claude, Anthropic, Codex ou OpenAI, seja em commit, PR, código ou documento.

## 14. Regras por linguagem

TypeScript
- `strict` ligado, ESLint e Prettier limpos.
- Arquivos em `kebab-case`, componentes e tipos em `PascalCase`, hooks `useAlgo`, constantes de módulo em `UPPER_SNAKE_CASE`.
- Funções puras de dados testadas com Vitest.

## 15. Verificação
Antes de commitar, a partir de cada pasta:
- `npm ci`
- `npm test`

Antes de abrir PR, no estado final da branch, depois de `git merge origin/main`:
- A verificação completa acima.
- Os testes ponta a ponta.
- O fluxo real descrito na spec, com o resultado de cada critério de aceite registrado no changelog da spec. Falhou um critério, não abre PR.

## 16. Comunicação
- Responder sempre em português do Brasil.
