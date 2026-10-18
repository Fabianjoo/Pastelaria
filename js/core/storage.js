/* APP STORAGE - Centralização de Estado e Persistência */
const TABELAS_SYNC = ['clientes', 'sessoes', 'pagamentos'];

// Conteúdo do registro sem o carimbo de tempo: é o que decide se ele mudou desde o último save.
function conteudoRegistro(r) {
    return JSON.stringify({ ...r, updated_at: undefined });
}

const AppStorage = {
    clientes: [],
    sessoes: [],
    pagamentos: [],
    // Exclusões (o registro com deleted_at) que o Supabase ainda não confirmou.
    exclusoesPendentes: { clientes: [], sessoes: [], pagamentos: [] },
    // Como cada registro estava no último save desta aba: { tabela: Map(id -> conteudoRegistro) }.
    ultimoEstado: {},

    salvarDados() {
        const alterados = this.registrarAlteracoes();
        this.salvarDadosLocal();
        if (typeof supabaseSalvar === 'function') {
            supabaseSalvar(alterados);
        }
    },

    // Compara os arrays com o último save desta aba: o que mudou ganha updated_at novo, e o que
    // saiu do array entra na fila de exclusões com deleted_at. Devolve só os alterados, por tabela.
    registrarAlteracoes() {
        const agora = new Date().toISOString();
        const alterados = {};
        for (const tabela of TABELAS_SYNC) {
            const anterior = this.ultimoEstado[tabela] || new Map();
            const removidos = new Map(anterior);
            alterados[tabela] = [];
            for (const r of this[tabela]) {
                removidos.delete(r.id);
                if (anterior.get(r.id) === conteudoRegistro(r)) continue;
                r.updated_at = agora;
                alterados[tabela].push(r);
            }
            for (const conteudo of removidos.values()) {
                this.exclusoesPendentes[tabela].push({ ...JSON.parse(conteudo), deleted_at: agora, updated_at: agora });
            }
        }
        return alterados;
    },

    registrarEstadoSalvo() {
        for (const tabela of TABELAS_SYNC) {
            this.ultimoEstado[tabela] = new Map(this[tabela].map(r => [r.id, conteudoRegistro(r)]));
        }
    },

    salvarDadosLocal() {
        localStorage.setItem('clientes', JSON.stringify(this.clientes));
        localStorage.setItem('sessoes', JSON.stringify(this.sessoes));
        localStorage.setItem('pagamentos', JSON.stringify(this.pagamentos));
        this.salvarExclusoesPendentes();
        this.registrarEstadoSalvo();
    },

    salvarExclusoesPendentes() {
        localStorage.setItem('exclusoesPendentes', JSON.stringify(this.exclusoesPendentes));
    },

    limparDados() {
        this.clientes = [];
        this.sessoes = [];
        this.pagamentos = [];
        this.exclusoesPendentes = { clientes: [], sessoes: [], pagamentos: [] };
        this.salvarDadosLocal();
    },

    getSessoesDoCliente(clienteId) {
        return this.sessoes.filter(s => s.clienteId === clienteId);
    },

    carregarDados() {
        const c = localStorage.getItem('clientes');
        const s = localStorage.getItem('sessoes');
        const p = localStorage.getItem('pagamentos');
        const e = localStorage.getItem('exclusoesPendentes');
        try { if (c) this.clientes = JSON.parse(c); } catch (e) { this.clientes = []; }
        try { if (s) this.sessoes = JSON.parse(s); } catch (e) { this.sessoes = []; }
        try { if (p) this.pagamentos = JSON.parse(p); } catch (e) { this.pagamentos = []; }
        try { if (e) this.exclusoesPendentes = { ...this.exclusoesPendentes, ...JSON.parse(e) }; } catch (err) { /* fila corrompida: recomeça vazia */ }
        this.registrarEstadoSalvo();
        // Depois do registrarEstadoSalvo, para o próximo save enviar os clientes migrados
        this.clientes.forEach(c => { if ('observacao' in c && !('observacoes' in c)) { c.observacoes = c.observacao; delete c.observacao; } });
    },

    carregarDadosRemoto() {
        if (typeof supabaseSync === 'function') {
            supabaseSync();
        }
    }
};

// Inicialização imediata do carregamento
AppStorage.carregarDados();
