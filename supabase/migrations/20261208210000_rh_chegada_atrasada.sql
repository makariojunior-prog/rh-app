-- Pergunta N minutos após a entrada prevista e aviso à gerência quando chega quem passou de 1 h de atraso.
alter table public.rh_alerta_ponto_config
  add column if not exists pergunta_atraso_min int not null default 30 check (pergunta_atraso_min between 15 and 240),
  add column if not exists avisar_chegada boolean not null default true;
alter table public.rh_alerta_ponto_config alter column pergunta_texto set default
  '{saudacao}, {nome}! Aqui é o RH. Não identificamos seu ponto hoje. Está tudo bem? Se houve algum problema, pode responder por aqui.';
update public.rh_alerta_ponto_config set pergunta_texto = replace(pergunta_texto, 'Bom dia, {nome}', '{saudacao}, {nome}');

alter table public.rh_alerta_ponto_envios add column if not exists ref text;
alter table public.rh_alerta_ponto_envios drop constraint if exists rh_alerta_ponto_envios_origem_check;
alter table public.rh_alerta_ponto_envios add constraint rh_alerta_ponto_envios_origem_check check (origem in ('auto','manual','chegada'));
-- um aviso por chegada (colaborador:período), número e dia
create unique index if not exists rh_alerta_ponto_envios_chegada_uq
  on public.rh_alerta_ponto_envios (data, numero, ref) where origem = 'chegada' and status <> 'erro';

select cron.schedule('rh-alerta-ponto', '*/5 * * * 1-6', $cron$
  select net.http_post(
    url := 'https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/rh-alerta-ponto',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rh_alerta_cron_secret')),
    body := '{"acao":"auto"}'::jsonb, timeout_milliseconds := 60000)
  where exists (select 1 from public.rh_alerta_ponto_config where envio_automatico or pergunta_ativa or avisar_chegada);
$cron$);
