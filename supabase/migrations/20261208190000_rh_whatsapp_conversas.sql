-- WhatsApp do RH: pergunta a quem não bateu ponto, respostas no Dashboard e histórico por colaborador.
alter table public.rh_alerta_ponto_config
  add column if not exists service_id text,
  add column if not exists pergunta_ativa boolean not null default false,
  add column if not exists pergunta_horario time not null default '08:00',
  add column if not exists pergunta_texto text not null default
    'Bom dia, {nome}! Aqui é o RH. Não identificamos seu ponto hoje. Está tudo bem? Se houve algum problema, pode responder por aqui.';

create table if not exists public.rh_wa_mensagens (
  id bigint generated always as identity primary key,
  colaborador_id text references public.colaboradores(id) on delete set null,
  nome text,
  numero text not null,
  direcao text not null check (direcao in ('enviada','recebida')),
  origem text not null check (origem in ('pergunta','teste','conversa')),
  tipo text not null default 'texto' check (tipo in ('texto','audio','imagem','documento')),
  texto text not null default '',
  arquivo_path text,
  id_externo text unique,
  data date not null,
  status text not null default 'ok' check (status in ('enviando','ok','erro')),
  erro text,
  criado_em timestamptz not null default now()
);
create index if not exists rh_wa_mensagens_data_idx on public.rh_wa_mensagens (data);
create index if not exists rh_wa_mensagens_colab_idx on public.rh_wa_mensagens (colaborador_id, criado_em);
create index if not exists rh_wa_mensagens_numero_idx on public.rh_wa_mensagens (numero, criado_em);
-- uma pergunta por colaborador e dia
create unique index if not exists rh_wa_mensagens_pergunta_uq
  on public.rh_wa_mensagens (colaborador_id, data) where origem = 'pergunta' and status <> 'erro';

-- Conversas podem ter dado de saúde: só administradores leem; só o backend grava.
alter table public.rh_wa_mensagens enable row level security;
drop policy if exists rh_admin_le on public.rh_wa_mensagens;
create policy rh_admin_le on public.rh_wa_mensagens for select to authenticated using (public.rh_is_admin());
revoke all on public.rh_wa_mensagens from public, anon, authenticated;
grant select on public.rh_wa_mensagens to authenticated;
grant all on public.rh_wa_mensagens to service_role;

insert into storage.buckets (id, name, public) values ('rh-wa-midia', 'rh-wa-midia', false) on conflict (id) do nothing;
drop policy if exists rh_wa_midia_admin_le on storage.objects;
create policy rh_wa_midia_admin_le on storage.objects for select to authenticated
  using (bucket_id = 'rh-wa-midia' and public.rh_is_admin());

select vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'rh_wa_webhook_secret')
where not exists (select 1 from vault.secrets where name = 'rh_wa_webhook_secret');

create or replace function public.rh_wa_webhook_confere(p_segredo text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'rh_wa_webhook_secret' and decrypted_secret = p_segredo);
$$;
revoke all on function public.rh_wa_webhook_confere(text) from public, anon, authenticated;
grant execute on function public.rh_wa_webhook_confere(text) to service_role;

select cron.schedule('rh-alerta-ponto', '*/5 * * * 1-6', $cron$
  select net.http_post(
    url := 'https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/rh-alerta-ponto',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rh_alerta_cron_secret')),
    body := '{"acao":"auto"}'::jsonb, timeout_milliseconds := 60000)
  where exists (select 1 from public.rh_alerta_ponto_config where envio_automatico or pergunta_ativa);
$cron$);
