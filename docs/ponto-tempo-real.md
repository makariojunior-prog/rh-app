# Ponto em tempo real: estado, aprendizados e pendências

Atualizado em 08/12/2026. Instalação e manutenção do agente: `agente-ponto/LEIA-ME.md`.

## Estado

Em produção e funcionando (PRs #32, #34, #35).

- Agente instalado no PC do iPonto, na fábrica (`DESKTOP-RURVRP0`), tarefa "RH - Agente do Ponto" a cada 5 min.
- Relógio Control iD iDClass 671 em `192.168.15.199:443`, rede `VIVOFIBRA-LUMAR` (PC em `192.168.15.19`).
- Primeiro envio: 3.784 marcações (desde 28/10). Todos os colaboradores ativos tinham CPF no cadastro.
- App: Banco de Ponto → 📡 Hoje, e card 🚨 Ausências do Dashboard (faltantes e atrasos).

## Como os dados fluem

- O agente lê **direto do relógio**; não depende da coleta nem do iPonto aberto.
- A **folha continua pelo CSV do iPonto**. A escala prevista também vem dele (últimas 6 semanas, mesmo dia
  da semana); sem importar CSV por mais de 6 semanas, o painel mostra "Sem escala".
- Quem não bate ponto (gerência): cadastro do colaborador → "Dispensado de bater ponto" (`dispensado_ponto`).
- O crachá do CSV é um número interno (1 a 3 dígitos), não o CPF.
- Escala (CSV) casa com o cadastro **pelo nome**; batidas casam pelo CPF. Uma letra diferente no iPonto vira
  "Sem escala" e também afeta a Folha.
- Faltantes só são apontados com leitura do relógio de até 20 min e sem erro (`pvLeituraConfiavel`).
- Atraso: mais de 10 min na entrada ou na volta do almoço (mesma regra da Folha); atraso com atestado não conta.

## Alerta por WhatsApp

- Função `rh-alerta-ponto` (sem JWT; segredo do cofre ou login admin), pela conexão do RH no DigiSAC.
- Números, horário e liga/desliga em ⚙️ Configurações; histórico em `rh_alerta_ponto_envios`; pg_cron `rh-alerta-ponto`.
- Não envia com o relógio sem leitura recente. Feriados cadastrados só no navegador não chegam à função;
  o automático se protege não enviando em dia sem nenhuma batida.
- Mexeu no bloco `PONTOVIVO`: rode `node scripts/gerar-painel-alerta.mjs` e publique a função de novo.

## WhatsApp do RH (conversas)

- Conexão "Setor de RH" no DigiSAC (`rh_alerta_ponto_config.service_id`); URL e token são os segredos `COMPRAS_WA_*`.
- `rh-wa-webhook` recebe as respostas (segredo `rh_wa_webhook_secret` no cofre, na URL cadastrada no DigiSAC).
- Histórico em `rh_wa_mensagens` (só admin lê); mídia no bucket privado `rh-wa-midia`.
- Pergunta automática liga em ⚙️ Configurações.

## Aprendizados

- **iDClass x PowerShell:** o .NET rejeita as respostas do relógio ("violação de protocolo.
  Section=ResponseStatusLine"). Só o `curl.exe` do Windows funciona. A porta 80 só redireciona para a 443.
- **PowerShell 5.1:** `byte[]` devolvido por função ou por `$x = if (...)` é "desenrolado" (vazio vira `$null`).
- **Teste com relógio simulado não basta:** os dois problemas só apareceram no aparelho. Para diagnosticar
  de longe, use o `DIAGNOSTICAR.bat`, que grava `DIAGNOSTICO.txt` na pasta do Drive.
- **Suporte remoto à fábrica:** pasta sincronizada do Google Drive (`G:\Meu Drive\Dados\Ponto` lá,
  `J:\My Drive\Dados\Ponto` no escritório) para enviar o pacote e ler os resultados.
- **Aba "Integração" do iPonto** não exporta batidas (só colaboradores e escalas/e-Social); "Exportar
  Batidas" é só FTP, até 4x por dia. Por isso a leitura é direta no relógio.
- **"Hab. comunicação pela Internet"** (cadastro do terminal) serve para o iPonto buscar o relógio de fora,
  não para o relógio enviar dados. Manter desmarcado: exigiria abrir porta no roteador.
- **Supabase:** não usar `db push` (histórico remoto diferente do local); usar `supabase db query --linked`.
  A CLI não tem permissão para `secrets set`; o token do agente vale pelo hash em `ponto_agente_tokens`.

## Pendências

- [ ] Trocar a senha de fábrica do relógio (depois: atualizar no iPonto e rodar o `INSTALAR.bat` de novo).
- [ ] Reservar no roteador o IP do relógio.
- [ ] Reimportar o CSV após as correções de nome (Marinete).
- [ ] Conferir no iPonto a escala de quem aparece como "Sem escala".
- [ ] Comparar batidas automáticas com o CSV por um ou dois meses antes de pensar em dispensar o CSV
      (o app precisaria tratar escalas, abonos e batidas esquecidas).

## Chegada com atraso e quadro da Produção (08/12/2026)

- A pergunta ao ausente sai `pergunta_atraso_min` (30) min após a entrada prevista, por até 2 h. Só a entrada; volta do almoço não pergunta.
- `avisar_chegada`: quem chega (ou volta do almoço) com mais de 1 h de atraso gera um aviso aos destinatários, uma vez por período.
- Ação `desfalques` (app de Produção, gestor/admin): faltas, atrasos, afastados e as respostas à pergunta do dia. O restante da conversa segue só para admins do RH.
