-- Colaboradores que não batem ponto (ex.: cargo de confiança, CLT art. 62): ficam fora do painel
-- 📡 Hoje e das faltas/atrasos do Dashboard. A tabela já tem GRANTs e RLS.
alter table public.colaboradores add column if not exists dispensado_ponto boolean not null default false;
