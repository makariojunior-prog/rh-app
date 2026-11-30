# CLAUDE.md

SPA de RH da **Cantina em Casa / Lumar Alimentos**, em um único arquivo: `index.html`
(~14.690 linhas, 1 MB). Interface e lógica em português (BR).

## ⚠️ Como trabalhar no index.html

**Nunca leia o arquivo inteiro** (passa de 200k tokens). Localize com `Grep "function NomePage"` e
leia com `offset`/`limit`. As linhas abaixo são aproximadas (o arquivo cresce): confirme com Grep.
Edições: `Edit` pontual; não reescreva blocos grandes.

Mapa (linha aprox.): constantes/Supabase 1–135 · utilitários 244–755 (`fmtBRL` 244, `enviarArquivoRH` 280,
`preencherTermo` 305, `parseCSV` 371, `parsePontoDetalhado` 408, `upsertRegistrosPonto` 434, `calcINSS` 513,
`calcFGTS` 532, `calcPericulosidade` 535, exportação Domínio `DOMINIO:INICIO/FIM` 538–720) · `DashboardPage` 763 ·
`AjudaPage` 1393 · `LoginPage` 1642 · `DocumentosColaborador` 1898 · `ColaboradoresPage` 2071 ·
`AcessosPage` 3048 · `AtestadosPage` 3391 · `FeriasPage` 3607 · `RecrutamentoPage` 3875
(`CampanhasRecrutamentoTab` 4730: publicar/pausar/excluir, ajuste da arte pela IA, alertas e análise de
desempenho; arte Feed/Story desenhada em canvas por `renderizarArteNoCanvas`, com quebra de linha/auto-fonte) ·
`AdiantamentosPage` 6755 · `GratificacoesTab` 7243 · `RelatoriosPage` 7597 · `ComprasPage` 7984 ·
`FuncoesPage` 8292 · `DocumentosLegaisEmpresa` 8665 · `NormasPage` 8782 · `ExamesPage` 9086 ·
`PontoPage` 10365 · `TermosPage` 10725 · `ModalExportacaoDominio` 10987 · `FolhaPage` 11260
(`calcularColab` ~11590) · `PainelColaborador` 12625 · `OrcamentoPage` 12767 · `ConfiguracoesPage` 12939 ·
`ComissoesPage` 12993 · `NoticiasTicker` 13459 · `SolicitarCompra` 13525 (botão do cabeçalho, envia ao app de
Compras) · `App()` 13584 (login, sidebar fixa/recolhível, roteamento, VT).

Vagas públicas: o site (Vercel, projeto `vagas-cantina`) está no repo `vagas-cantina`; `/vagas` aqui só redireciona para ele
(candidatos anônimos → `candidatos` + bucket `curriculos`). Migrations do RH em `supabase/migrations/`
(as antigas em `sql/`); edge functions em `supabase/functions` (`rh-usuarios`, `rh-campanha-ia`,
`rh-campanha-analise`). Backup do Supabase: `backup/` e `docs/backup/`.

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

Padrões (editáveis em ⚙️ Configurações): passagem VT `R$ 4,30`, DSR `R$ 7,20`.

## Manutenção deste arquivo (lembrete ao usuário)

Ao criar uma nova `...Page` ou adicionar/remover mais de ~100 linhas no `index.html`, rode
`Grep "^\s*function [A-Z]\w+\("`, compare com o mapa e, se alguma âncora estiver a mais de ~150 linhas do
registrado, **avise o usuário** (uma frase) e ofereça atualizar o mapa e o total. Se este arquivo passar
de ~80 linhas, avise também.

Ouvidoria: OuvidoriaPage tem a aba **QR Code / Cartaz** (QR do formul�rio p�blico, cartaz A4 em PNG/PDF e QR avulso em PNG/PDF vetorial). O desenho fica no bloco puro CARTAZ:INICIO/FIM do <head> (testes em scripts/cartaz.test.mjs); o QR vem do qrcode-generator (CDN sob demanda, devDependency s� para os testes). Subdom�nio ouvidoria.cantinaemcasa.com reescreve tudo para /ouvidoria/index.html (ercel.json).
