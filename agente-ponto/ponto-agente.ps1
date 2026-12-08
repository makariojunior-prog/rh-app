# Agente do Ponto — lê as batidas do relógio (Control iD iDClass 671) pela rede local e envia ao
# app do RH (edge function ponto-ingest). Roda no PC da empresa pelo Agendador de Tarefas, a cada
# 5 minutos. Só LÊ o relógio: não apaga nada e não interfere na coleta do iPonto.
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File ponto-agente.ps1           # rodada normal
#   powershell -ExecutionPolicy Bypass -File ponto-agente.ps1 -Teste    # só testa o relógio, não envia
#
# Configuração: config.json na mesma pasta (criado pelo instalar.ps1). Senha do relógio e token
# do agente ficam cifrados com DPAPI (só abrem neste computador).

param([switch]$Teste)

$ErrorActionPreference = 'Stop'
$VERSAO = '1.1.0'
$Pasta = Split-Path -Parent $MyInvocation.MyCommand.Path
$PastaLogs = Join-Path $Pasta 'logs'
New-Item -ItemType Directory -Force -Path $PastaLogs | Out-Null
$ArqLog = Join-Path $PastaLogs ("agente-{0:yyyyMMdd}.log" -f (Get-Date))

function Log([string]$msg) {
  $linha = "{0:dd/MM/yyyy HH:mm:ss} - {1}" -f (Get-Date), $msg
  Add-Content -Path $ArqLog -Value $linha -Encoding UTF8
  Write-Host $linha
}

# Limpa logs com mais de 30 dias
Get-ChildItem $PastaLogs -Filter 'agente-*.log' -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force -ErrorAction SilentlyContinue

Add-Type -AssemblyName System.Security
function Abrir([string]$cifrado) {
  if (-not $cifrado) { return '' }
  $bytes = [Convert]::FromBase64String($cifrado)
  $claro = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::LocalMachine)
  return [Text.Encoding]::UTF8.GetString($claro)
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# O iDClass responde de um jeito que o .NET/PowerShell rejeita ("violação de protocolo"), mas o curl
# que vem no Windows aceita. -k: o certificado do relógio é próprio (só a conversa com o relógio usa isto).
$Curl = Join-Path $env:SystemRoot 'System32\curl.exe'
function Chamar-Relogio([string]$url, [string]$json, [int]$segundos, [string]$pastaTmp) {
  if (-not (Test-Path $Curl)) { throw 'curl.exe não encontrado neste Windows.' }
  $id = [guid]::NewGuid().ToString('N')
  $ent = Join-Path $pastaTmp "$id.req"; $sai = Join-Path $pastaTmp "$id.res"; $err = Join-Path $pastaTmp "$id.err"
  $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try {
    [IO.File]::WriteAllText($ent, $json, (New-Object Text.UTF8Encoding($false)))
    $status = & $Curl -k -s -S -m $segundos -H 'Content-Type: application/json' -H 'Expect:' --data-binary "@$ent" -o $sai -w '%{http_code}' $url 2> $err
    $codigo = $LASTEXITCODE
    # Atribuição direta: um "$x = if (...) {...}" transforma byte[] vazio em $null
    $bytes = New-Object byte[] 0
    if (Test-Path $sai) { $bytes = [IO.File]::ReadAllBytes($sai) }
    $falha = if ($codigo -ne 0) { ((Get-Content $err -ErrorAction SilentlyContinue) -join ' ').Trim() } else { '' }
    return [pscustomobject]@{ Status = [int]("0$status"); Bytes = $bytes; Falha = $falha }
  }
  finally {
    Remove-Item $ent, $sai, $err -Force -ErrorAction SilentlyContinue
    $ErrorActionPreference = $eap
  }
}

$cfg = Get-Content (Join-Path $Pasta 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$RelogioUrl = $cfg.RelogioUrl.TrimEnd('/')
$RelogioUsuario = $cfg.RelogioUsuario
$RelogioSenha = Abrir $cfg.RelogioSenhaCifrada
$AgenteToken = Abrir $cfg.AgenteTokenCifrado
$IngestUrl = $cfg.IngestUrl
$EmpresaId = $cfg.EmpresaId
$Rep = $cfg.Rep
$Modo671 = [bool]$cfg.Modo671
$BackfillDias = if ($cfg.BackfillDias) { [int]$cfg.BackfillDias } else { 40 }

function Json([object]$obj) { return ($obj | ConvertTo-Json -Compress -Depth 5) }
# A vírgula impede o PowerShell de "desenrolar" o byte[] em object[] (o corpo sairia como "123 34 ...").
function Utf8([string]$s) { return , [Text.Encoding]::UTF8.GetBytes($s) }

function Ingest([hashtable]$corpo) {
  $corpo.empresa_id = $EmpresaId
  $corpo.rep = $Rep
  $corpo.versao = $VERSAO
  return Invoke-RestMethod -Method Post -Uri $IngestUrl -TimeoutSec 120 `
    -Headers @{ 'x-agente-token' = $AgenteToken } -ContentType 'application/json; charset=utf-8' `
    -Body (Utf8 (Json $corpo))
}

function Relogio([string]$caminho, [object]$corpo, [string]$sessao, [string]$extra) {
  $uri = "$RelogioUrl/$caminho"
  if ($sessao) { $uri += "?session=$sessao$extra" }
  $r = Chamar-Relogio $uri (Json $corpo) 60 $Pasta
  $texto = [Text.Encoding]::GetEncoding(28591).GetString($r.Bytes)
  if ($r.Status -ne 200) {
    $trecho = $texto.Substring(0, [Math]::Min(200, $texto.Length))
    throw "Relógio: $caminho respondeu $($r.Status). $($r.Falha) $trecho"
  }
  return $texto
}

$sessao = $null
try {
  # 1. Onde paramos?
  # (também valida internet + token; no -Teste serve de checagem do caminho até o app)
  $ultimoNsr = [int64](Ingest @{ acao = 'status' }).ultimo_nsr
  if ($Teste) { Log "App do RH: conexão e token OK (último NSR recebido: $ultimoNsr)." }

  # 2. Login no relógio
  $login = Relogio 'login.fcgi' @{ login = $RelogioUsuario; password = $RelogioSenha } $null | ConvertFrom-Json
  $sessao = $login.session
  if (-not $sessao) { throw 'O relógio não devolveu sessão (usuário/senha?).' }

  # 3. AFD a partir do próximo NSR (1ª vez: últimos $BackfillDias dias)
  if ($ultimoNsr -gt 0) {
    $pedido = @{ initial_nsr = $ultimoNsr + 1 }
  } else {
    $d = (Get-Date).AddDays(-$BackfillDias)
    $pedido = @{ initial_date = @{ day = $d.Day; month = $d.Month; year = $d.Year } }
  }
  $extra = ''
  if ($Modo671) { $pedido.mode = '671'; $extra = '&mode=671' }
  $afd = Relogio 'get_afd.fcgi' $pedido $sessao $extra
  if ($afd.TrimStart().StartsWith('{')) { throw "Relógio não entregou o AFD: $($afd.Substring(0, [Math]::Min(200, $afd.Length)))" }

  $linhas = @($afd -split "`r?`n" | Where-Object { $_ -match '^\d{9}[37]' -and $_.Substring(0, 9) -ne '000000000' })
  if ($Teste) {
    Log ("TESTE OK: relógio respondeu. {0} marcações no AFD. Primeiras linhas:" -f $linhas.Count)
    ($afd -split "`r?`n" | Select-Object -First 5) | ForEach-Object { Log "  $_" }
    return
  }

  # 4. Envia em lotes de 5.000 linhas
  $total = 0; $gravadas = 0
  for ($i = 0; $i -lt $linhas.Count; $i += 5000) {
    $fim = [Math]::Min($i + 4999, $linhas.Count - 1)
    $r = Ingest @{ acao = 'afd'; afd = ($linhas[$i..$fim] -join "`n") }
    $total += [int]$r.recebidas; $gravadas += [int]$r.gravadas
  }
  if ($linhas.Count -eq 0) { Ingest @{ acao = 'afd'; afd = '' } | Out-Null }
  Log ("OK: {0} marcações lidas, {1} novas gravadas (NSR anterior {2})." -f $total, $gravadas, $ultimoNsr)
}
catch {
  $msg = $_.Exception.Message
  Log "ERRO: $msg"
  if (-not $Teste) { try { Ingest @{ acao = 'erro'; mensagem = $msg } | Out-Null } catch { Log "Também falhou ao avisar o app: $($_.Exception.Message)" } }
  exit 1
}
finally {
  if ($sessao) { try { Relogio 'logout.fcgi' @{} $sessao | Out-Null } catch { } }
}
