const supabaseClient = (() => {
  if (!SUPABASE_CONFIG.url || !SUPABASE_CONFIG.anonKey) {
    console.warn('[Supabase] URL ou anonKey não configurados. Usando apenas localStorage.');
    return null;
  }
  try {
    return supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
  } catch (e) {
    console.warn('[Supabase] Erro ao criar cliente:', e.message);
    return null;
  }
})();

// Mapeamento de colunas lowercase do PostgreSQL → camelCase usado no JS
const CASE_MAP = {
  clienteid: 'clienteId',
  nomecliente: 'nomeCliente',
  pacoteid: 'pacoteId',
  totalsessoes: 'totalSessoes',
  sessoesrealizadas: 'sessoesRealizadas',
  datacadastro: 'dataCadastro',
  observacaocancelamento: 'observacaoCancelamento',
  datacancelamento: 'dataCancelamento',
};

function fixKeys(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[CASE_MAP[k] || k] = v;
  }
  return out;
}

const tempoRegistro = r => new Date(r.updated_at || 0).getTime();

// Último a escrever vence, registro a registro, pelo updated_at. Um registro ausente do banco
// nunca conta como excluído: só sai o que veio com deleted_at. Devolve também os pendentes,
// registros locais que o banco não tem ou tem numa versão mais velha, para reenviar.
function mergeRecords(localRecords, remoteRecords, exclusoes = []) {
  const remoteMap = new Map(remoteRecords.map(r => [r.id, r]));
  const excluidoEm = new Map(exclusoes.map(e => [e.id, tempoRegistro(e)]));
  const merged = [];
  const pendentes = [];
  let changed = false;

  for (const local of localRecords) {
    const remote = remoteMap.get(local.id);
    remoteMap.delete(local.id);
    if (remote && tempoRegistro(remote) > tempoRegistro(local)) {
      if (!remote.deleted_at) merged.push(remote);
      changed = true;
      continue;
    }
    merged.push(local);
    if (!remote || tempoRegistro(local) > tempoRegistro(remote)) pendentes.push(local);
  }

  for (const remote of remoteMap.values()) {
    if (remote.deleted_at) continue;
    if (excluidoEm.get(remote.id) >= tempoRegistro(remote)) continue; // exclusão local ainda na fila
    merged.push(remote);
    changed = true;
  }

  return { records: merged, changed, pendentes };
}

// O Supabase devolve no máximo 1000 linhas por requisição (Max rows da API), mesmo sem range:
// uma consulta só traz parte da tabela sem avisar. Busca em páginas, ordenadas por id para nenhuma
// linha pular de página. Devolve null se alguma página falhar, para o sync ignorar a tabela.
const TAMANHO_PAGINA = 1000;

async function buscarTodos(tabela) {
  const linhas = [];
  for (let inicio = 0; ; inicio += TAMANHO_PAGINA) {
    const { data, error } = await supabaseClient.from(tabela).select('*')
      .eq('user_id', AppStorage.currentUserId)
      .order('id')
      .range(inicio, inicio + TAMANHO_PAGINA - 1);
    if (error || !data) return null;
    linhas.push(...data);
    if (data.length < TAMANHO_PAGINA) return linhas;
  }
}

async function supabaseSync() {
  if (!supabaseClient) return;
  if (!AppStorage.currentUserId) return;

  try {
    // Traz também os excluídos: é assim que uma exclusão feita em outro aparelho chega aqui
    const respostas = await Promise.all(TABELAS_SYNC.map(buscarTodos));

    let precisaRenderizar = false;
    const pendentes = {};

    TABELAS_SYNC.forEach((tabela, i) => {
      const data = respostas[i];
      if (!data) return;
      const resultado = mergeRecords(AppStorage[tabela], data.map(fixKeys), AppStorage.exclusoesPendentes[tabela]);
      pendentes[tabela] = resultado.pendentes;
      if (resultado.changed) {
        AppStorage[tabela] = resultado.records;
        precisaRenderizar = true;
      }
    });

    if (precisaRenderizar) {
      AppStorage.salvarDadosLocal();

      if (typeof renderizarClientes === 'function') renderizarClientes();
      if (typeof renderDashboard === 'function') renderDashboard();
      if (typeof atualizarSessoesHoje === 'function') atualizarSessoesHoje();
      if (typeof renderCalendario === 'function') renderCalendario();
      if (typeof renderHistorico === 'function') renderHistorico();
    }

    supabaseSalvar(pendentes);
  } catch (e) {
    console.warn('[Supabase] Erro ao sincronizar dados:', e.message);
  }
}

// Envia só os registros recebidos (upsert). Nunca apaga linha: exclusão é o registro com deleted_at.
async function syncTableSupabase(table, registros) {
  const userId = AppStorage.currentUserId;
  if (!userId) return;

  const meusRegistros = registros.filter(r => !r.user_id || r.user_id === userId);
  if (meusRegistros.length === 0) return;

  const agora = new Date().toISOString();

  // Normaliza chaves para lowercase (PostgreSQL não-quotado é case-folded). deleted_at vai
  // sempre, para que um registro enviado sem ele fique ativo no banco.
  const todasChaves = [...new Set(['deleted_at', ...meusRegistros.flatMap(r => Object.keys(r))])];
  const normalizados = meusRegistros.map(r => {
    const obj = {};
    for (const chave of todasChaves) {
      obj[chave.toLowerCase()] = r[chave] !== undefined ? r[chave] : null;
    }
    obj.user_id = userId;
    obj.updated_at = r.updated_at || agora;
    return obj;
  });

  const { error } = await supabaseClient.from(table).upsert(normalizados, {
    onConflict: 'id',
    ignoreDuplicates: false
  });

  if (error) {
    console.error('[Supabase] Erro no upsert:', error.message, error.details, error.hint, error.code);
    throw error;
  }
}

// alterados: { tabela: [registros] }. As exclusões pendentes vão junto em todo envio até o banco confirmar.
async function supabaseSalvar(alterados = {}) {
  if (!supabaseClient || !AppStorage.currentUserId) return;

  const results = await Promise.allSettled(TABELAS_SYNC.map(async tabela => {
    const exclusoes = [...AppStorage.exclusoesPendentes[tabela]];
    await syncTableSupabase(tabela, [...(alterados[tabela] || []), ...exclusoes]);
    AppStorage.exclusoesPendentes[tabela] = AppStorage.exclusoesPendentes[tabela].filter(e => !exclusoes.includes(e));
  }));

  AppStorage.salvarExclusoesPendentes();

  for (const r of results) {
    if (r.status === 'rejected') {
      console.warn('[Supabase] Erro ao salvar:', r.reason?.message, r.reason?.details, r.reason?.hint);
    }
  }
}
