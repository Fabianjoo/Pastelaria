-- =============================================================
-- Migration: exclusão reversível (deleted_at)
-- Execute no SQL Editor do Supabase ANTES de publicar o código que
-- envia deleted_at: sem a coluna, o upsert do app falha.
-- =============================================================

-- deleted_at preenchido = excluído; NULL = ativo. O app nunca apaga linha.
ALTER TABLE clientes   ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE sessoes    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE pagamentos ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- -------------------------------------------------------------
-- Consultar e restaurar (não fazem parte da migration)
-- -------------------------------------------------------------

-- O que foi excluído, do mais recente para o mais antigo:
--   SELECT id, nome, deleted_at FROM clientes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC;
--   SELECT id, nomecliente, tipo, servico, data, deleted_at FROM sessoes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC;
--   SELECT id, clienteid, pacoteid, valor, data, deleted_at FROM pagamentos WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC;

-- Restaurar: o updated_at novo faz os aparelhos trazerem o registro de volta
-- no próximo login ou recarregamento da página.
--   UPDATE clientes SET deleted_at = NULL, updated_at = NOW() WHERE id = <id>;
