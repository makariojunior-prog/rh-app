-- Alerta diário de faltas e atrasos por WhatsApp (edge function rh-alerta-ponto).
-- Envio pela conexão DigiSAC do Compras (segredos COMPRAS_WA_*); nada de compras_* é alterado.

create table if not exists public.rh_alerta_ponto_config (
  id boolean primary key default true check (id),
  envio_automatico boolean not null default false,
  horario time not null default '09:00'
);
insert into public.rh_alerta_ponto_config (id) values (true) on conflict do nothing;

create table if not exists public.rh_alerta_ponto_destinatarios (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  numero text not null unique check (numero ~ '^55[0-9]{10,11}$'),
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table if not exists public.rh_alerta_ponto_envios (
  id bigint generated always as identity primary key,
  data date not null,
  numero text not null,
  nome text,
  origem text not null check (origem in ('auto','manual')),
  status text not null default 'enviando' check (status in ('enviando','enviado','erro')),
  erro text,
  criado_em timestamptz not null default now()
);
-- no máximo um envio automático por número e dia (a linha é reservada antes de enviar)
create unique index if not exists rh_alerta_ponto_envios_auto_uq
  on public.rh_alerta_ponto_envios (data, numero) where origem = 'auto' and status <> 'erro';

alter table public.rh_alerta_ponto_config enable row level security;
alter table public.rh_alerta_ponto_destinatarios enable row level security;
alter table public.rh_alerta_ponto_envios enable row level security;

drop policy if exists rh_admin on public.rh_alerta_ponto_config;
create policy rh_admin on public.rh_alerta_ponto_config for all to authenticated
  using (public.rh_is_admin()) with check (public.rh_is_admin());
drop policy if exists rh_admin on public.rh_alerta_ponto_destinatarios;
create policy rh_admin on public.rh_alerta_ponto_destinatarios for all to authenticated
  using (public.rh_is_admin()) with check (public.rh_is_admin());
drop policy if exists rh_admin_le on public.rh_alerta_ponto_envios;
create policy rh_admin_le on public.rh_alerta_ponto_envios for select to authenticated
  using (public.rh_is_admin());

revoke all on public.rh_alerta_ponto_config, public.rh_alerta_ponto_destinatarios, public.rh_alerta_ponto_envios from public, anon, authenticated;
grant select, update on public.rh_alerta_ponto_config to authenticated;
grant select, insert, update, delete on public.rh_alerta_ponto_destinatarios to authenticated;
grant select on public.rh_alerta_ponto_envios to authenticated;
grant all on public.rh_alerta_ponto_config, public.rh_alerta_ponto_destinatarios, public.rh_alerta_ponto_envios to service_role;

-- Segredo do agendador, guardado no cofre
select vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'rh_alerta_cron_secret')
where not exists (select 1 from vault.secrets where name = 'rh_alerta_cron_secret');

create or replace function public.rh_alerta_cron_confere(p_segredo text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'rh_alerta_cron_secret' and decrypted_secret = p_segredo);
$$;
revoke all on function public.rh_alerta_cron_confere(text) from public, anon, authenticated;
grant execute on function public.rh_alerta_cron_confere(text) to service_role;

-- A cada 5 min, seg a sáb; só chama a função com o envio automático ligado (o horário é conferido lá).
select cron.schedule('rh-alerta-ponto', '*/5 * * * 1-6', $cron$
  select net.http_post(
    url := 'https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/rh-alerta-ponto',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rh_alerta_cron_secret')),
    body := '{"acao":"auto"}'::jsonb)
  where exists (select 1 from public.rh_alerta_ponto_config where envio_automatico);
$cron$);
