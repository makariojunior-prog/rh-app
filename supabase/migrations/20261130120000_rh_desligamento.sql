-- Processo de desligamento. Enquanto em_desligamento = true o colaborador continua ativo,
-- mas a Folha o retira do fechamento mensal e o lista na aba Rescisões. A rescisão é
-- concluída preenchendo data_encerramento (coluna já existente).
-- Só adiciona colunas: RLS e GRANTs da tabela colaboradores continuam valendo.

ALTER TABLE public.colaboradores ADD COLUMN IF NOT EXISTS em_desligamento boolean NOT NULL DEFAULT false;
ALTER TABLE public.colaboradores ADD COLUMN IF NOT EXISTS desligamento_aviso date;
ALTER TABLE public.colaboradores ADD COLUMN IF NOT EXISTS desligamento_previsto date;

COMMENT ON COLUMN public.colaboradores.em_desligamento
  IS 'Em processo de desligamento: sai da folha mensal e vai para o fechamento da rescisão.';
COMMENT ON COLUMN public.colaboradores.desligamento_aviso
  IS 'Data do aviso / início do processo. Define a partir de qual folha sai do fechamento mensal.';
COMMENT ON COLUMN public.colaboradores.desligamento_previsto
  IS 'Data prevista de saída. A data efetiva fica em data_encerramento.';
