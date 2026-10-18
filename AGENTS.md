# AGENTS.md — Sessão 10 (Clínica Daniandrade)

Projeto estático (Vanilla JS, HTML5, CSS3). Sem build, sem dependências, sem package manager.

## Executar
Abra `index.html` em qualquer navegador moderno.

Testes do sync (Node 18+, sem dependências): `node --test 'tests/*.test.js'`. Rode ao mexer em `js/core/storage.js` ou `js/core/supabase.js`.

## Script load order (index.html)
Dependência importa porque módulos sobrescrevem funções globais:
1. `@supabase/supabase-js` (CDN) — cria `window.supabase`
2. `js/core/supabase-config.js` — `SUPABASE_CONFIG` (URL + anonKey)
3. `js/core/supabase.js` — `supabaseClient`, `supabaseSync()`, `supabaseSalvar()`
4. `js/core/auth.js` — `AppAuth` (login/signup/forgot-password/logout via Supabase Auth)
5. `js/core/storage.js` — AppStorage global (clientes, sessoes, pagamentos)
6. `js/modules/clientes.js` — define `abrirPopover`, `cadastrarCliente`, etc.
7. `js/utils/masks.js` — input masks via listeners
8. `js/utils/formatters.js` — `parseMoeda`, `formatMoeda`
9. `js/modules/infoCliente.js` — **sobrescreve** `abrirPopover()` de clientes.js (intencional) — exibe info do cliente + abas de sessões avulsas, pacotes e pagamentos
10. `js/modules/relatorioPacote.js` — `imprimirRelatorioPacote()`: abre o relatório do pacote em aba A4 (a impressão fica no botão "Imprimir" da própria aba; o botão "Baixar imagem" gera um PNG da folha via `html-to-image`, carregado da CDN dentro da aba)
11. `js/modules/sessoes.js` — hoje/calendário/histórico
12. `js/modules/dashboard.js` — financeiro (inclui receita de pagamentos de pacotes)
13. `js/modules/modal.js` — modal de cancelamento
14. `js/utils/cep.js` — busca automática de endereço via ViaCEP
15. `js/main.js` — inicialização (`DOMContentLoaded`)

## Autenticação (Supabase Auth)
- `AppAuth` (`js/core/auth.js`) gerencia login/signup/logout/forgot-password via Supabase Auth.
- Na inicialização, `AppAuth.init()` verifica sessão existente. Se não houver sessão, exibe a tela de login e bloqueia o app.
- O fluxo de **"Esqueci minha senha"** envia email via `supabaseClient.auth.resetPasswordForEmail()`. O evento `PASSWORD_RECOVERY` é capturado em `onAuthStateChange` para exibir o formulário de nova senha.
- O link de recovery é detectado via `window.location.hash` com parâmetro `type=recovery` **antes** do Supabase processar o hash, prevenindo race conditions.
- Um **guard** impede que `SIGNED_IN` inicialize o app durante o fluxo de recovery (auto-login prevenido).
- Após atualizar a senha, `getSession()` + `onAuth()` é chamado explicitamente porque `SIGNED_IN` dispara dentro de `updateUser()` enquanto `isPasswordRecovery` ainda é `true`, fazendo o guard pular o evento.
- App inteiro (`initApp()`) só é chamado após autenticação bem-sucedida.
- Botão "Sair" no header faz logout via `supabaseClient.auth.signOut()`.
- RLS policies no Supabase restringem acesso a `authenticated` — a anon key pública não permite operações sem login.
- **Importante:** No Supabase Dashboard, vá em Authentication > Settings e desabilite "Confirm email" para evitar limite de envio de emails durante testes.

## Regras de estado
- **Nunca acesse `localStorage` diretamente.** Use sempre `AppStorage.salvarDados()` e `AppStorage.carregarDados()`.
- `salvarDados()` persiste em localStorage + Supabase (assíncrono, fire-and-forget) e envia **só os registros que mudaram** desde o último save da aba (`ultimoEstado`); o que mudou ganha `updated_at`. Envio da tabela inteira faz um aparelho ou aba desatualizado sobrescrever o que outro gravou. Usa `Promise.allSettled` — falha em uma tabela não trava as outras.
- **Exclusão é reversível (soft delete).** As três tabelas têm `deleted_at` (preenchido = excluído). Para excluir, tire o registro do array e chame `salvarDados()`: ele entra em `AppStorage.exclusoesPendentes` e sobe com `deleted_at` até o Supabase confirmar. O app só faz upsert, nunca `delete()`, e os arrays de `AppStorage` guardam só registros ativos. Consultar e restaurar: `supabase-migration-deleted_at.sql`.
- `supabaseSync()` (login e recarregamento) mescla registro a registro pelo `updated_at`, e o mais novo vence. Traz também os excluídos, que é como uma exclusão chega aos outros aparelhos, e reenvia o que o banco não tem ou tem mais velho. Registro que falta no banco continua ativo. Também normaliza **case das colunas** (lowercase no upsert, camelCase no recebimento) e inclui registros legados **sem `user_id`**.
- **Leitura do Supabase é paginada** (`buscarTodos()`, páginas de 1000 ordenadas por `id`). A API devolve no máximo 1000 linhas por requisição (Max rows), sem erro: um `select` sem `range` traz só parte da tabela.
- `carregarDados()` carrega de localStorage (síncrono). `carregarDadosRemoto()` carrega do Supabase em background.
- Estado centralizado em `AppStorage.clientes`, `AppStorage.sessoes` e `AppStorage.pagamentos`.
- Para configurar Supabase: preencha `js/core/supabase-config.js` com URL e anonKey do projeto, e execute `supabase-schema.sql` no SQL Editor do Supabase.

## Convenções de dados
- Telefone: mínimo 14 caracteres (com máscara) para ser válido.
- CPF: mínimo 14 caracteres quando preenchido.
- CEP: mínimo 9 caracteres quando preenchido.
- Status possíveis de sessão: `pendente`, `andamento`, `concluida`, `cancelada`, `agendada`, `ativo`.
- Sessão de pacote (`tipo: 'pacote'`) rastreia `sessoesRealizadas` e `totalSessoes`.
- Ao **excluir cliente**, sessões passadas/em andamento são preservadas; apenas futuras são removidas.
- A sessão possui apenas um campo `status` (valores: `pendente`, `andamento`, `concluida`, `cancelada`, `agendada`, `ativo`). O campo `finalizada` foi removido.
- **Pagamentos de pacote** são armazenados em `AppStorage.pagamentos` com `pacoteId`, `clienteId`, `valor`, `data`, `obs`. O dashboard inclui receita de pagamentos no cálculo financeiro.
- **Cancelar sessão de pacote** decrementa `sessoesRealizadas` do pacote, permitindo remarcar.
- **Busca de clientes** na lista filtra por nome, telefone, CEP e CPF simultaneamente.

## Dashboard e UI
- Dashboard re-renderiza a cada 10 segundos (via `setInterval` em `main.js`).
- Relógio na header bate a cada 1 segundo e re-renderiza sessões de hoje.
- Sessões concluídas recebem estilo verde (`sessao-concluida`) na lista de hoje e no histórico.
- **Calendário** exibe todas as sessões independente de status, com distinção visual (cor, strikethrough) para não-ativas. Itens do calendário têm botão **"Confirmar sessão"**.
- Grid layout usa `grid-template-areas` explícito para seções responsivas.
- Botão "Cancelar sessão" abre modal em `modal.js` (a função `cancelarSessao` comentada em `clientes.js` não é usada).
- **Relatório do pacote** (botão "Imprimir relatório" no card de pacote): lista as sessões ligadas ao pacote sem as canceladas, completa com vagas vazias até `totalSessoes`, e o título/selo seguem o `status` do pacote. O rodapé com nome e especialidades da profissional fica em `RELATORIO_ASSINATURA` (`relatorioPacote.js`). Cor e traço dos SVGs do relatório ficam em atributos (`currentColor`), não em regras CSS, porque o `html-to-image` não leva o CSS dos filhos do SVG para a imagem.

## Agent skills

### Issue tracker

Issues locais em markdown, em `.scratch/<feature>/` (sem GitHub Issues). Veja `docs/agents/issue-tracker.md`.

### Triage labels

Os cinco papéis padrão (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), gravados na linha `Status:` de cada issue. Veja `docs/agents/triage-labels.md`.

### Domain docs

Single-context: um `GLOSSARY.md` e `docs/adr/` na raiz. Veja `docs/agents/domain.md`.
