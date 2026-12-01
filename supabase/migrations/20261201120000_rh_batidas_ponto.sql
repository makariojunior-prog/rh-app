-- Ponto em tempo real: batidas brutas lidas do relógio (iDClass 671) pelo agente local.
--
-- Fluxo: agente-ponto/ponto-agente.ps1 (PC da empresa, a cada 5 min) lê o AFD do relógio pela
-- rede local e envia à edge function ponto-ingest, que grava aqui com service_role.
-- O app só LÊ (painel "📡 Hoje" do Banco de Ponto). O fechamento da folha continua pelo CSV
-- do iPonto (registros_ponto) até as batidas automáticas serem validadas.

create table if not exists public.batidas_ponto (
  id bigint generated always as identity primary key,
  empresa_id text not null check (empresa_id in ('cantina','lumar')), -- pelo CPF do colaborador (padrão: a do agente)
  rep text not null,                       -- identificação do relógio (config do agente)
  nsr bigint not null,                     -- número sequencial do registro no AFD
  tipo smallint not null,                  -- 3 (REP-C) ou 7 (REP-P)
  layout text not null default '671',      -- '671' ou '1510'
  data date not null,                      -- data no relógio
  hora text not null check (hora ~ '^\d{2}:\d{2}$'),
  data_hora timestamptz not null,
  cpf text check (cpf is null or cpf ~ '^\d{11}$'),
  pis text,
  recebido_em timestamptz not null default now(),
  unique (rep, nsr)                        -- o NSR é sequencial por relógio
);
create index if not exists idx_batidas_ponto_dia on public.batidas_ponto(empresa_id, data);
create index if not exists idx_batidas_ponto_cpf on public.batidas_ponto(empresa_id, cpf, data);

-- Saúde do agente: último contato, último NSR e último erro (o painel avisa se parar).
create table if not exists public.ponto_agentes (
  empresa_id text not null check (empresa_id in ('cantina','lumar')),
  rep text not null,
  ultimo_contato timestamptz,
  ultimo_nsr bigint,
  ultima_batida timestamptz,
  ultimo_erro text,
  ultimo_erro_em timestamptz,
  versao text,
  primary key (empresa_id, rep)
);

-- Tokens dos agentes: só o hash SHA-256 (hex). Só a edge function (service_role) lê.
-- Trocar o token: inserir o hash novo e marcar o antigo com ativo = false.
create table if not exists public.ponto_agente_tokens (
  token_sha256 text primary key check (token_sha256 ~ '^[0-9a-f]{64}$'),
  descricao text,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);
alter table public.ponto_agente_tokens enable row level security;
revoke all on public.ponto_agente_tokens from public, anon, authenticated;
grant all on public.ponto_agente_tokens to service_role;

alter table public.batidas_ponto enable row level security;
alter table public.ponto_agentes enable row level security;

do $pol$
begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='batidas_ponto' and policyname='rh_member_select') then
    create policy rh_member_select on public.batidas_ponto for select to authenticated
      using ((select public.rh_is_member()));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='ponto_agentes' and policyname='rh_member_select') then
    create policy rh_member_select on public.ponto_agentes for select to authenticated
      using ((select public.rh_is_member()));
  end if;
end $pol$;

-- Batidas são registro legal: o app só lê; quem escreve é a edge function (service_role).
revoke all on public.batidas_ponto from public, anon, authenticated;
revoke all on public.ponto_agentes from public, anon, authenticated;
grant select on public.batidas_ponto to authenticated;
grant select on public.ponto_agentes to authenticated;
grant all on public.batidas_ponto to service_role;
grant all on public.ponto_agentes to service_role;
