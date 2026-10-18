// Testes do sync localStorage <-> Supabase. Rodar com: node --test 'tests/*.test.js'
// Carrega js/core/supabase.js e js/core/storage.js de verdade, cada "aparelho" num contexto próprio,
// todos falando com o mesmo banco falso em memória.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO = path.join(__dirname, '..');
const USER = 'u1';
// Como o PostgREST do Supabase: no máximo isto de linhas por requisição (Max rows da API), com ou sem range
const MAX_ROWS = 1000;

function criarBanco() {
  const linhas = { clientes: [], sessoes: [], pagamentos: [] };
  const client = {
    from(tabela) {
      return {
        select() {
          const filtros = [];
          let ordem = null, inicio = 0, fim = Infinity;
          const consulta = {
            eq(col, val) { filtros.push(r => r[col] === val); return consulta; },
            order(col) { ordem = col; return consulta; },
            range(de, ate) { inicio = de; fim = ate; return consulta; },
            then(ok, falha) {
              const todas = linhas[tabela].filter(r => filtros.every(f => f(r))).map(r => ({ ...r }));
              if (ordem) todas.sort((a, b) => a[ordem] - b[ordem]);
              const data = todas.slice(inicio, Math.min(fim + 1, inicio + MAX_ROWS));
              return Promise.resolve({ data, error: null }).then(ok, falha);
            }
          };
          return consulta;
        },
        delete() {
          return { in: (col, ids) => { linhas[tabela] = linhas[tabela].filter(r => !ids.includes(r[col])); return Promise.resolve({ error: null }); } };
        },
        upsert(registros) {
          for (const r of registros) {
            const i = linhas[tabela].findIndex(x => x.id === r.id);
            // ON CONFLICT DO UPDATE só mexe nas colunas enviadas; o trigger do schema carimba updated_at
            if (i >= 0) linhas[tabela][i] = { ...linhas[tabela][i], ...r, updated_at: new Date().toISOString() };
            else linhas[tabela].push({ ...r });
          }
          return Promise.resolve({ error: null });
        }
      };
    }
  };
  return { linhas, client };
}

function criarLocalStorage() {
  const dados = {};
  return { getItem: k => (k in dados ? dados[k] : null), setItem: (k, v) => { dados[k] = String(v); } };
}

function criarAparelho(banco, localStorage = criarLocalStorage()) {
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    localStorage,
    supabase: { createClient: () => banco.client },
    SUPABASE_CONFIG: { url: 'x', anonKey: 'x' }
  });
  for (const f of ['js/core/supabase.js', 'js/core/storage.js']) {
    vm.runInContext(fs.readFileSync(path.join(REPO, f), 'utf8'), ctx, { filename: f });
  }
  const rodar = codigo => vm.runInContext(codigo, ctx);
  return {
    rodar,
    // Mesmo caminho do AppAuth.onAuth -> initApp
    async entrar() { rodar(`AppStorage.currentUserId = '${USER}'; AppStorage.carregarDados(); AppStorage.carregarDadosRemoto();`); await esperarSync(); },
    // Mesmo padrão dos handlers da UI: muda o array e chama salvarDados()
    async salvar(codigo) { rodar(`${codigo}; AppStorage.salvarDados();`); await esperarSync(); },
    ids(tabela) { return JSON.parse(rodar(`JSON.stringify(AppStorage.${tabela}.map(r => r.id))`)); }
  };
}

// O banco falso resolve tudo em microtasks; um tick de timer espera o sync terminar.
const esperarSync = () => new Promise(r => setTimeout(r, 0));

const ativos = (banco, tabela) => banco.linhas[tabela].filter(r => !r.deleted_at).map(r => r.id);

function semear(banco) {
  banco.linhas.clientes.push({ id: 1, user_id: USER, nome: 'Antiga', updated_at: '2026-01-01T00:00:00.000Z' });
}

test('aparelho desatualizado não apaga registros criados em outro aparelho', async () => {
  const banco = criarBanco();
  semear(banco);
  const A = criarAparelho(banco), B = criarAparelho(banco);
  await A.entrar();
  await B.entrar();

  await A.salvar(`AppStorage.clientes.push({ id: 2, user_id: '${USER}', nome: 'Nova' })`);
  await A.salvar(`AppStorage.sessoes.push({ id: 3, user_id: '${USER}', tipo: 'pacote', clienteId: 2, totalSessoes: 5, status: 'ativo' })`);
  await A.salvar(`AppStorage.pagamentos.push({ id: 4, user_id: '${USER}', pacoteId: 3, clienteId: 2, valor: 100, data: '2026-10-18' })`);

  await B.salvar(`AppStorage.clientes.find(c => c.id === 1).nome = 'Antiga editada'`);

  assert.deepStrictEqual(ativos(banco, 'clientes').sort(), [1, 2]);
  assert.deepStrictEqual(ativos(banco, 'sessoes'), [3]);
  assert.deepStrictEqual(ativos(banco, 'pagamentos'), [4]);
  assert.strictEqual(banco.linhas.clientes.find(c => c.id === 1).nome, 'Antiga editada');
});

test('duas abas no mesmo navegador: a aba desatualizada não apaga o que a outra criou', async () => {
  const banco = criarBanco();
  semear(banco);
  const ls = criarLocalStorage();
  const aba1 = criarAparelho(banco, ls), aba2 = criarAparelho(banco, ls);
  await aba1.entrar();
  await aba2.entrar();

  await aba1.salvar(`AppStorage.clientes.push({ id: 2, user_id: '${USER}', nome: 'Nova' })`);
  await aba2.salvar(`AppStorage.clientes.find(c => c.id === 1).nome = 'Antiga editada'`);

  assert.deepStrictEqual(ativos(banco, 'clientes').sort(), [1, 2]);
});

test('excluir preenche deleted_at, mantém a linha no banco e some nos outros aparelhos', async () => {
  const banco = criarBanco();
  semear(banco);
  banco.linhas.sessoes.push({ id: 3, user_id: USER, tipo: 'avulsa', clienteid: 1, status: 'agendada', updated_at: '2026-01-01T00:00:00.000Z' });
  const A = criarAparelho(banco), B = criarAparelho(banco);
  await A.entrar();
  await B.entrar();

  await A.salvar(`AppStorage.clientes = AppStorage.clientes.filter(c => c.id !== 1); AppStorage.sessoes = AppStorage.sessoes.filter(s => s.id !== 3)`);

  for (const [tabela, id] of [['clientes', 1], ['sessoes', 3]]) {
    const linha = banco.linhas[tabela].find(r => r.id === id);
    assert.ok(linha, `${tabela}#${id} continua no banco`);
    assert.ok(linha.deleted_at, `${tabela}#${id} tem deleted_at`);
  }

  await B.entrar();
  assert.deepStrictEqual(B.ids('clientes'), []);
  assert.deepStrictEqual(B.ids('sessoes'), []);
});

test('restaurar no banco (deleted_at = null) traz o registro de volta', async () => {
  const banco = criarBanco();
  semear(banco);
  const A = criarAparelho(banco);
  await A.entrar();
  await A.salvar(`AppStorage.clientes = AppStorage.clientes.filter(c => c.id !== 1)`);
  assert.deepStrictEqual(A.ids('clientes'), []);

  // UPDATE clientes SET deleted_at = NULL WHERE id = 1; (o trigger carimba updated_at)
  Object.assign(banco.linhas.clientes.find(c => c.id === 1), { deleted_at: null, updated_at: new Date(Date.now() + 1000).toISOString() });

  await A.entrar();
  assert.deepStrictEqual(A.ids('clientes'), [1]);
});

test('registro que só existe no localStorage volta para o banco no login', async () => {
  const banco = criarBanco();
  const ls = criarLocalStorage();
  ls.setItem('clientes', JSON.stringify([{ id: 9, user_id: USER, nome: 'Só local' }]));
  const A = criarAparelho(banco, ls);
  await A.entrar();

  assert.deepStrictEqual(ativos(banco, 'clientes'), [9]);
});

test('exclusão feita sem conexão é reenviada no próximo login', async () => {
  const banco = criarBanco();
  semear(banco);
  const ls = criarLocalStorage();
  const A = criarAparelho(banco, ls);
  await A.entrar();

  const upsertOriginal = banco.client.from;
  banco.client.from = tabela => ({ ...upsertOriginal(tabela), upsert: () => Promise.resolve({ error: { message: 'offline' } }) });
  await A.salvar(`AppStorage.clientes = AppStorage.clientes.filter(c => c.id !== 1)`);
  banco.client.from = upsertOriginal;

  const A2 = criarAparelho(banco, ls); // recarregou a página
  await A2.entrar();
  assert.deepStrictEqual(A2.ids('clientes'), []);
  assert.ok(banco.linhas.clientes.find(c => c.id === 1).deleted_at);
});

test('traz todas as linhas mesmo acima do limite de 1000 por requisição do Supabase', async () => {
  const banco = criarBanco();
  for (let id = 1; id <= 2 * MAX_ROWS + 230; id++) {
    banco.linhas.sessoes.push({ id, user_id: USER, tipo: 'avulsa', clienteid: 1, status: 'agendada', updated_at: '2026-01-01T00:00:00.000Z' });
  }
  const A = criarAparelho(banco);
  await A.entrar();

  assert.strictEqual(A.ids('sessoes').length, 2 * MAX_ROWS + 230);
});
