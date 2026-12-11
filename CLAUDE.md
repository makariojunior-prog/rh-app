# CLAUDE.md

SPA de RH da **Cantina em Casa / Lumar Alimentos**, em um único arquivo: `index.html`
(~17.300 linhas, 1,2 MB). Interface e lógica em português (BR).

## ⚠️ Como trabalhar no index.html

**Nunca leia o arquivo inteiro** (passa de 200k tokens). Localize com `Grep "function NomePage"` e
leia com `offset`/`limit`. As linhas abaixo são aproximadas (o arquivo cresce): confirme com Grep.
Edições: `Edit` pontual; não reescreva blocos grandes.

Mapa (linha aprox.): constantes/Supabase 1–135 · cartaz Ouvidoria `CARTAZ:INICIO/FIM` 150 · painel do ponto
`PONTOVIVO:INICIO/FIM` 317 · horários com vigência e comunicado à Contabilidade `HORARIOS:INICIO/FIM` 443–695
(testes em `scripts/horarios.test.mjs`) · utilitários 700–1400 (`fmtBRL` 791, `enviarArquivoRH` 827,
`preencherTermo` 852, `parseCSV` 938, `parsePontoDetalhado` 975, `upsertRegistrosPonto` 1001, `calcINSS` 1080,
`calcFGTS` 1099, `calcPericulosidade` 1102, exportação Domínio `DOMINIO:INICIO/FIM` 1224–1399) ·
`DashboardPage` 1508 · `AjudaPage` 2237 · `LoginPage` 2486 · `DocumentosColaborador` 2742 ·
`HorariosCargaModal` 2966 (📥 Carga de horários) · `ColaboradoresPage` 3095 · `AcessosPage` 4278 ·
`AtestadosPage` 4622 · `FeriasPage` 4838 · `RecrutamentoPage` 5106
(`CampanhasRecrutamentoTab` 5961: publicar/pausar/excluir, ajuste da arte pela IA, alertas e análise de
desempenho; arte Feed/Story desenhada em canvas por `renderizarArteNoCanvas`, com quebra de linha/auto-fonte) ·
`AdiantamentosPage` 7986 · `GratificacoesTab` 8474 · `RelatoriosPage` 8828 · `ComprasPage` 9215 ·
`FuncoesPage` 9523 · `DocumentosLegaisEmpresa` 9896 · `NormasPage` 10013 · `ExamesPage` 10317 ·
`PontoAoVivo` 11635 (aba 📡 Hoje) · `PontoPage` 11769 · `TermosPage` 12148 · `ModalExportacaoDominio` 12410 ·
`FolhaPage` 12683 (`calcularColab` ~13143) · `PainelColaborador` 14301 · `OrcamentoPage` 14445 ·
`ConfiguracoesPage` 14777 · `OuvidoriaPage` 14833 · `ComissoesPage` 15319 · `NoticiasTicker` 15785 ·
`CHAMADOS:INICIO/FIM` 15851–16164 · `SolicitarCompra` 16166 (botão do cabeçalho, envia ao app de Compras) ·
`App()` 16225 (login, sidebar fixa/recolhível, roteamento, VT).

Horários: histórico por vigência na tabela `colaborador_horarios` (`colaborador_id` é texto; linha-base `2000-01-01`);
`pvJornadaEm(c, iso)` resolve a jornada pela data. O comunicado à Contabilidade sai só por clique de admin, pela ação
`comunicado_horario` da edge function `rh-alerta-ponto` (número em `rh_alerta_ponto_config.contabilidade_numero`).

Vagas públicas: o site (Vercel, projeto `vagas-cantina`) está no repo `vagas-cantina`; `/vagas` aqui só redireciona para ele
(candidatos anônimos → `candidatos` + bucket `curriculos`). Migrations do RH em `supabase/migrations/`
(as antigas em `sql/`); edge functions em `supabase/functions` (`rh-usuarios`, `rh-campanha-ia`,
`rh-campanha-analise`, `ponto-ingest`, `rh-alerta-ponto`, `rh-wa-webhook`). Backup do Supabase: `backup/` e `docs/backup/`.

## Executar

Dev sem build: abra `index.html` (ou `python3 -m http.server 4599`); o Babel do CDN transpila o JSX
no navegador. Produção: a Vercel roda `npm run build` (`scripts/build.mjs`), que pré-compila o
`<script type="text/babel">` com as mesmas opções do Babel do navegador e publica só `dist/` (index sem
Babel + `app.<hash>.js` com cache imutável, ícones). Testes: `npm test`. jsPDF carrega sob
demanda (`carregarJsPDF`). Cabeçalhos e redirecionamentos em `vercel.json`.

## Backend — Supabase compartilhado

Projeto `taicaxtjtikdajmhtsxc`, também usado pelo CRM (`crm_*`, `varejo_*`, `atacado_*`, `deals`,
`visits`…), pelo Compras (`compras_*`) e pelo Marketing (`mkt_*`; o RH só lê) — **não altere
tabelas/políticas desses domínios**. (`compras` e `compras_alertas` são do RH: compras de funcionários
descontadas em folha.)

- Auth e-mail/senha (`_supa.auth`). `perfis` guarda `role` (admin/usuario), `empresa_id`
  (`cantina`/`lumar`), `paginas` permitidas e `dark_mode`.
- RLS: tabelas do RH exigem `rh_is_member()` (perfil com role admin ou `paginas` não vazio);
  `perfis` só o próprio (sem mudar papel/páginas — gatilho `rh_perfis_guard`) ou `rh_is_admin()`.
  Permissão por página ainda é só no cliente; isolamento por `empresa_id` é pendência.
- Buckets privados: `exames-aso`, `rh-documentos`, `curriculos` (abrir com `abrirCurriculo`).
- `localStorage` (`rh_*`) só para cache/UI: `rh_feriados`, `rh_folha_marc`, `rh_folha_ajustes`, `rh_colab_api`.

**GRANT explícito em tabelas novas (desde 30/10/2026):** o Supabase não concede mais acesso à API de
Dados automaticamente em `public`; sem GRANT a API devolve "permission denied" (vale também ao recriar o
schema). Toda migration que cria tabela/view em `public` traz os GRANTs:
`GRANT SELECT, INSERT, UPDATE, DELETE ON public.t TO authenticated, service_role;` (view: só `SELECT`;
só backend: `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ALL ... TO service_role`). Nada a
`anon` sem leitura pública intencional (a RLS segue sendo a proteção de linha). Funções: `REVOKE ALL
... FROM PUBLIC` e `GRANT EXECUTE` só a quem precisa.

## Fluxo Ponto → Folha

1. CSV do relógio de ponto (Cracha, Nome, Data, batidas, Hora Extra) importado em Banco de Ponto
   ou VT → `parsePontoDetalhado()` → `upsertRegistrosPonto()` grava em `registros_ponto`.
2. `FolhaPage` lê o período (dia 26 do mês anterior a 25 do mês de referência). Status por dia:
   trabalhou / falta / atestado / atestado_meio / férias / folga / abono.
3. Feriados BR via `calcularFeriadosBR` (Páscoa por Meeus/Jones/Butcher).
4. `calcularColab()` calcula perda de DSR, dias CAJU, horas extras, assiduidade e descontos.
5. Exporta CSV (`;`, para Excel) e PDF; a folha pode ser salva em `folha_mensal`.

Ponto em tempo real: o agente PowerShell `agente-ponto/` (PC do iPonto, na fábrica) lê o AFD do relógio
iDClass 671 a cada 5 min e envia à edge function `ponto-ingest` (sem JWT; token conferido pelo hash em
`ponto_agente_tokens`) → `batidas_ponto` (empresa pelo CPF do colaborador). Só leitura no app: Banco de Ponto
→ 📡 Hoje. A folha segue pelo CSV. Também no card 🚨 Ausências do Dashboard. O iDClass só responde ao `curl.exe`.
WhatsApp do RH (`rh-alerta-ponto`, `rh-wa-webhook`) avisa a gerência e pergunta ao ausente; o app de Produção lê a ação `desfalques`.
Instalação: `agente-ponto/LEIA-ME.md`; estado, aprendizados e pendências: `docs/ponto-tempo-real.md`.

Padrões (editáveis em ⚙️ Configurações): passagem VT `R$ 4,30`, DSR `R$ 7,20`.

## Manutenção deste arquivo (lembrete ao usuário)

Ao criar uma nova `...Page` ou adicionar/remover mais de ~100 linhas no `index.html`, rode
`Grep "^\s*function [A-Z]\w+\("`, compare com o mapa e, se alguma âncora estiver a mais de ~150 linhas do
registrado, **avise o usuário** (uma frase) e ofereça atualizar o mapa e o total. Se este arquivo passar
de ~80 linhas, avise também.

Ouvidoria: OuvidoriaPage tem a aba **QR Code / Cartaz** (QR do formul�rio p�blico, cartaz A4 em PNG/PDF e QR avulso em PNG/PDF vetorial). O desenho fica no bloco puro CARTAZ:INICIO/FIM do <head> (testes em scripts/cartaz.test.mjs); o QR vem do qrcode-generator (CDN sob demanda, devDependency s� para os testes). Subdom�nio ouvidoria.cantinaemcasa.com reescreve tudo para /ouvidoria/index.html (ercel.json).

## Chamados entre áreas

Módulo compartilhado com Comercial, RH, Compras, Loja e Produção: tabelas `chamados`/`chamado_eventos` e funções
`chamado_*` (migration e doc no repo `comercial-crm`, `docs/CHAMADOS.md`; não crie cópia da migration aqui). Código: `index.html`, bloco `CHAMADOS:INICIO/FIM` (página `chamados`, card no Dashboard).
Os componentes são cópias entre os apps: ao mudar aqui, replique nos outros.
