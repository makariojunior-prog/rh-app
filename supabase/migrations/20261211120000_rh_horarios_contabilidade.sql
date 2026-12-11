-- Horários de trabalho com data de início (vigência) + aviso à Contabilidade por WhatsApp.
-- Aplicado em produção em 11/12/2026 (colaboradores.id é text, não uuid; por isso colaborador_id é text).
--
-- 1) colaborador_horarios: histórico de horários. Cada mudança vira uma linha nova com a data em que
--    passa a valer (vigencia_inicio). Nada é apagado nem editado: folha e ponto de datas antigas
--    continuam usando o horário que valia naquele dia.
-- 2) Linha-base: a jornada que cada colaborador tem hoje, valendo desde 2000-01-01 (idempotente).
-- 3) rh_alerta_ponto_config.contabilidade_numero: WhatsApp da Contabilidade (sem valor aqui: o repositório
--    é público; o número entra com um UPDATE na publicação).
-- 4) rh_alerta_ponto_envios: aceita o envio 'comunicado_horario' e guarda o texto enviado (registro).

create table if not exists public.colaborador_horarios (
  id uuid primary key default gen_random_uuid(),
  colaborador_id text not null references public.colaboradores(id) on delete cascade,
  vigencia_inicio date not null,
  jornada text not null default 'SEG-SAB' check (jornada in ('SEG-SAB', 'SEG-SEX')),
  entrada text,            -- 'HH:MM'
  saida text,              -- 'HH:MM'
  intervalo text,          -- livre: '12:00 às 13:00' ou '15 minutos'
  aviso_enviado_em timestamptz,  -- quando o comunicado desta mudança foi enviado à Contabilidade
  criado_em timestamptz not null default now(),
  criado_por text,
  unique (colaborador_id, vigencia_inicio)
);

create index if not exists colaborador_horarios_colab_idx
  on public.colaborador_horarios (colaborador_id, vigencia_inicio desc);

alter table public.colaborador_horarios enable row level security;
drop policy if exists rh_membro on public.colaborador_horarios;
create policy rh_membro on public.colaborador_horarios for all to authenticated
  using (public.rh_is_member()) with check (public.rh_is_member());

grant select, insert, update, delete on public.colaborador_horarios to authenticated, service_role;
revoke all on public.colaborador_horarios from anon;

-- Linha-base (jornada de hoje). Não mexe em quem já tem histórico.
insert into public.colaborador_horarios (colaborador_id, vigencia_inicio, jornada, criado_por)
select c.id, date '2000-01-01', coalesce(nullif(c.jornada, ''), 'SEG-SAB'), 'migracao'
from public.colaboradores c
on conflict (colaborador_id, vigencia_inicio) do nothing;

alter table public.rh_alerta_ponto_config add column if not exists contabilidade_numero text;

alter table public.rh_alerta_ponto_envios add column if not exists texto text;
alter table public.rh_alerta_ponto_envios drop constraint if exists rh_alerta_ponto_envios_origem_check;
alter table public.rh_alerta_ponto_envios add constraint rh_alerta_ponto_envios_origem_check
  check (origem in ('auto', 'manual', 'chegada', 'comunicado_horario'));
-- um comunicado por número e referência (a mesma mudança não sai duas vezes sem pedido explícito)
create unique index if not exists rh_alerta_ponto_envios_comunicado_uq
  on public.rh_alerta_ponto_envios (numero, ref) where origem = 'comunicado_horario' and status <> 'erro';
