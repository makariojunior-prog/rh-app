# Agente do Ponto (ponto em tempo real)

Lê as batidas do relógio **Control iD iDClass 671** pela rede da fábrica a cada 5 minutos e
envia ao app do RH. No app, elas aparecem em **📋 Banco de Ponto → 📡 Hoje (tempo real)**:
quem faltou, quem chegou atrasado, quem está trabalhando ou no intervalo.

```
iDClass 671 ──(rede local)──> PC do iPonto (fábrica): C:\PontoAgente\ponto-agente.ps1 (a cada 5 min)
                                     │ HTTPS + x-agente-token
                                     ▼
                 Supabase: edge function ponto-ingest ──> batidas_ponto ──> App RH: 📡 Hoje
```

- O agente **só lê** o relógio (AFD, o arquivo oficial de marcações). Não apaga nada e não
  interfere no iPonto, que continua sendo o sistema oficial (tratamentos, abonos, espelho).
- A **folha continua fechando pelo CSV do iPonto** até validarmos as batidas automáticas.
- Usa só o PowerShell que já vem no Windows: nada a instalar.
- A empresa de cada batida vem do **CPF do colaborador** (um relógio pode atender as duas empresas).

## Arquivos

| Arquivo | Papel |
|---|---|
| `INSTALAR.bat` | o que a funcionária executa (dois cliques). Copia o pacote para `C:\Users\Public`, pede administrador, roda o `instalar.ps1` e devolve `RESULTADO-INSTALACAO.txt` à pasta de origem |
| `instalar.ps1` | acha o relógio na rede, testa login (admin/admin; só pergunta a senha se falhar), testa o envio, cria a tarefa agendada "RH - Agente do Ponto" (SYSTEM, a cada 5 min) e faz o primeiro envio (últimos 40 dias) |
| `ponto-agente.ps1` | o agente. `-Teste` só verifica app + relógio, sem enviar |
| `DIAGNOSTICAR.bat` + `diagnostico.ps1` | só testam a conexão com o relógio (porta, TLS, login) e gravam `DIAGNOSTICO.txt`; não instalam nada |
| `config-inicial.json` | **não vai para o git**: token do agente + endereço da função. Só no pacote do Drive; apagado depois da instalação |

## Entrega para a fábrica (já feita em 01/12/2026)

O pacote fica em **Meu Drive › Dados › Ponto › Instalador-Agente-Ponto** (pasta sincronizada com o
PC do iPonto), com `LEIA-ME - COMO INSTALAR.txt` para a funcionária. Quando ela instalar,
`RESULTADO-INSTALACAO.txt` aparece na mesma pasta; e o painel 📡 Hoje mostra a última leitura.

### Gerar um pacote novo / trocar o token

1. Gerar um token aleatório (≥ 24 caracteres) e cadastrar só o **hash**:
   ```sql
   insert into public.ponto_agente_tokens(token_sha256, descricao)
   values (encode(sha256(convert_to('<TOKEN>', 'UTF8')), 'hex'), 'Agente fábrica - <data>');
   -- desativar o antigo: update public.ponto_agente_tokens set ativo = false where token_sha256 = '...';
   ```
   (alternativa: secret `PONTO_AGENTE_TOKEN` na função, que também é aceito)
2. Copiar `INSTALAR.bat`, `instalar.ps1`, `ponto-agente.ps1` para a pasta do Drive e criar
   `config-inicial.json`:
   ```json
   { "IngestUrl": "https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/ponto-ingest",
     "EmpresaId": "cantina", "Rep": "idclass-001",
     "RelogioUsuario": "admin", "RelogioSenha": "admin", "AgenteToken": "<TOKEN>" }
   ```
3. Reinstalar por cima é seguro: mantém IP e senha já salvos e troca o que veio no pacote.

## Banco e função (já aplicados em 01/12/2026)

- Migration `supabase/migrations/20261201120000_rh_batidas_ponto.sql` (aplicada com
  `supabase db query --linked -f ...`, porque o histórico remoto de migrations não bate com o local).
- Publicação: `supabase functions deploy ponto-ingest --no-verify-jwt`.

## Conferir e manter (no PC da fábrica)

- Logs: `C:\PontoAgente\logs\agente-AAAAMMDD.log` (guarda 30 dias).
- Rodar na hora: `Start-ScheduledTask -TaskName 'RH - Agente do Ponto'`
- Mudou IP/senha do relógio: rodar o `INSTALAR.bat` de novo.
- O painel avisa quando o agente fica mais de 20 min sem contato (PC desligado ou sem internet)
  ou quando não consegue ler o relógio. Nenhuma batida se perde: quando o PC volta, o agente
  continua do último NSR recebido.

## Requisitos para o painel funcionar bem

- **CPF no cadastro de cada colaborador**: é por ele que a batida (Portaria 671) é associada.
  Batidas com CPF desconhecido aparecem em "Batidas não identificadas".
- **Escala prevista**: vem do último CSV do iPonto importado (colunas de horário previsto),
  pelo mesmo dia da semana nas últimas 6 semanas. Sem CSV recente, o colaborador aparece como
  "Sem escala" (as batidas aparecem do mesmo jeito).

## Comunicação com o relógio (aprendido na instalação, 08/12/2026)

- A conversa com o iDClass é feita pelo **`curl.exe` do Windows**, não por `Invoke-WebRequest`: o .NET
  rejeita as respostas do aparelho ("violação de protocolo. Section=ResponseStatusLine").
- HTTPS na porta 443 com certificado próprio (a porta 80 só redireciona). Login padrão do aparelho,
  AFD em modo 671. Instalado no PC `DESKTOP-RURVRP0`; relógio em `192.168.15.199` (rede VIVOFIBRA-LUMAR).
- Se o IP do relógio mudar, rode o `INSTALAR.bat` de novo (vale reservar o IP no roteador).

## Se a instalação falhar

| Mensagem | Causa provável |
|---|---|
| "Não encontrei o relógio automaticamente" | PC em outra rede/VLAN; digitar o IP (iPonto → Comunicação → Configuração dos Coletores) |
| "não respondeu como relógio Control iD" | IP errado ou relógio desligado |
| "recusou a senha 3 vezes" | senha do relógio (menu do aparelho) |
| teste falha nos dois modos em `get_afd.fcgi` | firmware com API diferente: mandar o RESULTADO-INSTALACAO.txt para ajuste |
| "Token do agente inválido" | token do pacote não cadastrado/ativo em `ponto_agente_tokens` |
