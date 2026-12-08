-- Número do crachá no iPonto: liga o CSV do ponto ao colaborador mesmo com o nome escrito diferente.
alter table public.colaboradores add column if not exists cracha_ponto text;

-- Preenche (sem zeros à esquerda) quem hoje já casa pelo nome, usando o crachá do registro mais recente.
update public.colaboradores c set cracha_ponto = u.cracha
from (
  select distinct on (empresa_id, upper(trim(colaborador_nome)))
         empresa_id, upper(trim(colaborador_nome)) as nome, ltrim(cracha, '0') as cracha
  from public.registros_ponto where ltrim(coalesce(cracha, ''), '0') <> ''
  order by empresa_id, upper(trim(colaborador_nome)), data desc
) u
where c.ativo and c.cracha_ponto is null and c.empresa_id = u.empresa_id and upper(trim(c.nome)) = u.nome;
