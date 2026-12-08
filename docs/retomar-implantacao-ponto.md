# Retomar: implantação do ponto em tempo real na fábrica

Situação em 08/12/2026: o código está em produção (PR #32), mas o agente ainda **não foi instalado**
no PC do iPonto. Banco sem nenhuma batida. Pacote intocado em
**Meu Drive › Dados › Ponto › Instalador-Agente-Ponto** (o PC da fábrica vê como `G:\Meu Drive\...`).

## Prompt para colar na nova sessão (notebook)

```
Vou implantar na fábrica o agente do ponto em tempo real do rh-app (PR #32, já em produção).
Leia primeiro: docs/retomar-implantacao-ponto.md, agente-ponto/LEIA-ME.md e a seção
"Ponto em tempo real" do CLAUDE.md.

Contexto: o relógio é um Control iD iDClass 671 (REP), na rede da fábrica, usado pelo iPonto Plus
6.7 (Inspell). O agente PowerShell (agente-ponto/ponto-agente.ps1) lê o AFD do relógio pela API local
(login.fcgi → get_afd.fcgi → logout.fcgi) a cada 5 min e envia à edge function ponto-ingest
(token próprio, verificado pelo hash em ponto_agente_tokens) → batidas_ponto. O app mostra em
Banco de Ponto → 📡 Hoje. O pacote de instalação (INSTALAR.bat + instalar.ps1 + ponto-agente.ps1 +
config-inicial.json com o token) está no Google Drive em Dados/Ponto/Instalador-Agente-Ponto.

Estou na fábrica com o notebook. Me ajude a:
1. Antes de instalar, testar do notebook (na mesma rede) se o relógio responde: achar o IP
   (iPonto → Comunicação → Configuração dos Coletores) e testar POST https://<IP>/login.fcgi e
   get_afd.fcgi com PowerShell, aceitando o certificado autoassinado. Sem me pedir para colar senhas no chat.
2. Rodar o INSTALAR.bat no PC do iPonto e ler o RESULTADO-INSTALACAO.txt que ele grava na pasta.
3. Confirmar no banco (supabase db query --linked) que ponto_agentes tem contato recente e que
   batidas_ponto recebeu os últimos 40 dias; conferir colaboradores sem CPF e batidas não identificadas.
4. Se get_afd.fcgi falhar nos dois modos (671 e padrão), ajustar o agente ao firmware real,
   regerar o pacote no Drive e commitar a correção em uma branch com PR.
```

## O que já sabemos (não refazer)

- Migration e função já aplicadas. **Não usar `supabase db push`**: o histórico remoto de migrations não
  bate com o local. Para SQL use `supabase db query --linked "..."` ou `-f arquivo.sql`.
- A CLI tem permissão para SQL e deploy (`supabase functions deploy ponto-ingest --no-verify-jwt`),
  mas **não** para `supabase secrets set`. Por isso o token vale pelo hash na tabela `ponto_agente_tokens`.
- O valor do token só existe no `config-inicial.json` do pacote (apagado após instalar). Perdeu?
  Gere outro e cadastre o hash (passo a passo em `agente-ponto/LEIA-ME.md`).
- A empresa de cada batida vem do CPF do colaborador. Sem CPF no cadastro, a batida cai em
  "não identificadas".
- Atraso no painel segue a regra da Folha: mais de 10 min na entrada ou na volta do almoço.
- Ainda não validado no aparelho real: o formato exato do `get_afd.fcgi` (`initial_nsr`/`initial_date`,
  `mode: "671"`) e se o relógio usa HTTPS ou HTTP.

## Checagens rápidas

```sql
select rep, empresa_id, ultimo_contato, ultimo_nsr, ultima_batida, ultimo_erro from public.ponto_agentes;
select data, count(*) from public.batidas_ponto group by data order by data desc limit 10;
select count(*) filter (where cpf is null) sem_cpf, count(*) from public.batidas_ponto;
```

No PC do iPonto: logs em `C:\PontoAgente\logs\`, tarefa agendada "RH - Agente do Ponto".
