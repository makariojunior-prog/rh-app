# Instala o Agente do Ponto no PC do iPonto (na rede do relógio).
# Quem instala: dois cliques em INSTALAR.bat (ele copia os arquivos para uma pasta local, pede
# permissão de administrador e chama este script). Pode rodar de novo quantas vezes precisar.
#
# O que faz, sem perguntar nada no caso normal:
#   1. Procura o relógio Control iD na rede local (portas 443/80, resposta do /login.fcgi)
#   2. Entra com o usuário/senha de config-inicial.json (padrão admin/admin); só pergunta a senha se falhar
#   3. Grava C:\PontoAgente\config.json com a senha e o token cifrados (DPAPI, só abrem neste PC)
#   4. Testa relógio + app (tenta o modo 671 e, se falhar, o modo padrão)
#   5. Cria a tarefa agendada "RH - Agente do Ponto" (a cada 5 min, conta SYSTEM, sem janela) e roda uma vez
#   6. Deixa RESULTADO-INSTALACAO.txt ao lado (o INSTALAR.bat copia para o Drive, para o RH conferir)

$ErrorActionPreference = 'Stop'
$Aqui = $PSScriptRoot
$Destino = 'C:\PontoAgente'
$NomeTarefa = 'RH - Agente do Ponto'
$Resultado = Join-Path $Aqui 'RESULTADO-INSTALACAO.txt'
Set-Content -Path $Resultado -Value "Instalação do Agente do Ponto - $(Get-Date -Format 'dd/MM/yyyy HH:mm') - PC $env:COMPUTERNAME" -Encoding UTF8

function Diz([string]$msg, [string]$cor = 'Gray') {
  Write-Host $msg -ForegroundColor $cor
  Add-Content -Path $Resultado -Value $msg -Encoding UTF8
}
function Fim([bool]$ok) {
  if ($ok) {
    Set-Content -Path (Join-Path $Aqui 'INSTALADO-OK') -Value 'ok'
    Diz "`n=====================================================" Green
    Diz '  PRONTO! O agente do ponto foi instalado.' Green
    Diz '  Pode fechar esta janela. Nada mais precisa ser feito.' Green
    Diz '=====================================================' Green
  } else {
    Diz "`n=====================================================" Red
    Diz '  NAO FOI POSSIVEL TERMINAR A INSTALACAO.' Red
    Diz '  Tire uma foto desta tela e envie ao Makario.' Red
    Diz '=====================================================' Red
  }
  Read-Host "`nTecle ENTER para fechar" | Out-Null
  if ($ok) { exit 0 } else { exit 1 }
}

trap { Diz "ERRO: $($_.Exception.Message)" Red; Fim $false }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Diz 'Este instalador precisa de permissão de administrador. Use o INSTALAR.bat e clique em SIM.' Red; Fim $false }

Diz "`n=== Agente do Ponto - instalação ===`n" Cyan

# ---- Configuração inicial (vem pronta no pacote; config.json antigo mantém o que já existe) ----
$ini = $null
$arqIni = Join-Path $Aqui 'config-inicial.json'
if (Test-Path $arqIni) { $ini = Get-Content $arqIni -Raw -Encoding UTF8 | ConvertFrom-Json }
$arqCfg = Join-Path $Destino 'config.json'
$antiga = $null
if (Test-Path $arqCfg) { $antiga = Get-Content $arqCfg -Raw -Encoding UTF8 | ConvertFrom-Json }
if (-not $ini -and -not $antiga) { throw 'config-inicial.json não encontrado no pacote.' }

Add-Type -AssemblyName System.Security
function Cifrar([string]$t) {
  [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine))
}
function Abrir([string]$c) {
  if (-not $c) { return '' }
  [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($c), $null, [Security.Cryptography.DataProtectionScope]::LocalMachine))
}
function Valor($nome, $padrao) {
  if ($ini -and $ini.$nome) { return $ini.$nome }
  if ($antiga -and $antiga.$nome) { return $antiga.$nome }
  return $padrao
}

$IngestUrl = Valor 'IngestUrl' 'https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/ponto-ingest'
$EmpresaId = Valor 'EmpresaId' 'cantina'
$Rep = Valor 'Rep' 'idclass-001'
$Usuario = Valor 'RelogioUsuario' 'admin'
$Token = if ($ini -and $ini.AgenteToken) { $ini.AgenteToken } else { Abrir $antiga.AgenteTokenCifrado }
$Senha = if ($antiga -and $antiga.RelogioSenhaCifrada) { Abrir $antiga.RelogioSenhaCifrada } else { Valor 'RelogioSenha' 'admin' }
if (-not $Token) { throw 'Token do agente ausente.' }

# ---- 1. Achar o relógio ----
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls11 -bor [Net.SecurityProtocolType]::Tls
$script:UltimaFalha = ''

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

function Tentar-Login([string]$base, [string]$usr, [string]$pwd) {
  # Devolve 'ok' (entrou), 'senha' (é um Control iD, mas recusou a senha) ou $null (não é o relógio)
  $r = Chamar-Relogio "$base/login.fcgi" (@{ login = $usr; password = $pwd } | ConvertTo-Json -Compress) 10 $env:TEMP
  $txt = [Text.Encoding]::UTF8.GetString($r.Bytes)
  if ($txt -match '"session"\s*:\s*"([^"]+)"') {
    Chamar-Relogio "$base/logout.fcgi?session=$($Matches[1])" '{}' 5 $env:TEMP | Out-Null
    return 'ok'
  }
  if ($txt -match '^\s*\{.*"(error|code)"') { return 'senha' }
  $script:UltimaFalha = "$base : status $($r.Status) $($r.Falha) $($txt.Substring(0, [Math]::Min(200, $txt.Length)))"
  return $null
}

function Achar-Relogio {
  $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' } | ForEach-Object IPAddress)
  $abertos = @()
  foreach ($ip in $ips) {
    $rede = $ip -replace '\.\d+$', ''
    Diz "  Procurando na rede $rede.x ..."
    $tent = @()
    foreach ($i in 1..254) {
      foreach ($porta in 443, 80) {
        $c = New-Object Net.Sockets.TcpClient
        $tent += , @($c, $c.BeginConnect("$rede.$i", $porta, $null, $null), "$rede.$i", $porta)
      }
    }
    Start-Sleep -Milliseconds 2500
    foreach ($t in $tent) {
      if ($t[1].IsCompleted -and $t[0].Connected) { $abertos += , @($t[2], $t[3]) }
      $t[0].Close()
    }
  }
  $achados = @()
  foreach ($a in $abertos) {
    if ($ips -contains $a[0]) { continue }
    $base = if ($a[1] -eq 443) { "https://$($a[0])" } else { "http://$($a[0])" }
    $r = Tentar-Login $base $Usuario $Senha
    if ($r) { $achados += [pscustomobject]@{ Url = $base; Login = $r } }
  }
  return $achados
}

$RelogioUrl = $null; $estado = $null
if ($antiga -and $antiga.RelogioUrl) {
  $estado = Tentar-Login $antiga.RelogioUrl $Usuario $Senha
  if ($estado) { $RelogioUrl = $antiga.RelogioUrl }
}
if (-not $RelogioUrl) {
  Diz 'Procurando o relógio de ponto na rede (leva até 1 minuto)...' Cyan
  $achados = @(Achar-Relogio)
  $ok = @($achados | Where-Object { $_.Login -eq 'ok' })
  $escolhido = if ($ok.Count) { $ok[0] } elseif ($achados.Count) { $achados[0] } else { $null }
  if (-not $escolhido) {
    Diz 'Não encontrei o relógio automaticamente.' Yellow
    Diz 'No iPonto: Comunicação > Configuração dos Coletores > veja o IP do "IDCLASS 671".' Yellow
    $ipDig = (Read-Host 'Digite o IP do relógio (ex.: 192.168.0.50)').Trim()
    if (-not $ipDig) { throw 'IP do relógio não informado.' }
    foreach ($b in "https://$ipDig", "http://$ipDig") {
      $estado = Tentar-Login $b $Usuario $Senha
      if ($estado) { $escolhido = [pscustomobject]@{ Url = $b; Login = $estado }; break }
      Diz "  Detalhe técnico: $script:UltimaFalha"
    }
    if (-not $escolhido) { throw "O endereço $ipDig não respondeu como relógio Control iD. Confira o IP e se este PC está na mesma rede do relógio." }
  }
  $RelogioUrl = $escolhido.Url; $estado = $escolhido.Login
  if ($achados.Count -gt 1) { Diz "  (encontrei $($achados.Count) aparelhos Control iD; usando $RelogioUrl)" }
}
Diz "Relógio encontrado: $RelogioUrl" Green

# ---- 2. Senha do relógio (só pergunta se a atual não entrou) ----
$tent = 0
while ($estado -ne 'ok') {
  $tent++
  if ($tent -gt 3) { throw 'O relógio recusou a senha 3 vezes.' }
  Diz 'O relógio não aceitou a senha padrão.' Yellow
  $Usuario = (Read-Host "Usuário do relógio (Enter = $Usuario)").Trim() | ForEach-Object { if ($_) { $_ } else { $Usuario } }
  $sec = Read-Host 'Senha do relógio (é a mesma do menu do relógio; não aparece ao digitar)' -AsSecureString
  $Senha = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  $estado = Tentar-Login $RelogioUrl $Usuario $Senha
}
Diz 'Login no relógio: OK' Green

# ---- 3. Instalar arquivos e config ----
New-Item -ItemType Directory -Force -Path $Destino | Out-Null
Copy-Item (Join-Path $Aqui 'ponto-agente.ps1') $Destino -Force
function Gravar-Config([bool]$modo671) {
  [ordered]@{
    RelogioUrl = $RelogioUrl; RelogioUsuario = $Usuario; RelogioSenhaCifrada = (Cifrar $Senha)
    AgenteTokenCifrado = (Cifrar $Token); IngestUrl = $IngestUrl; EmpresaId = $EmpresaId; Rep = $Rep
    Modo671 = $modo671; BackfillDias = 40
  } | ConvertTo-Json | Set-Content -Path $arqCfg -Encoding UTF8
}
# Só Administradores e SYSTEM acessam a pasta
icacls $Destino /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null

# ---- 4. Testar (modo 671; se o relógio não aceitar, modo padrão) ----
$agente = Join-Path $Destino 'ponto-agente.ps1'
$passou = $false
foreach ($m in $true, $false) {
  Gravar-Config $m
  Diz "Testando leitura das batidas (modo $(if ($m) { '671' } else { 'padrão' }))..." Cyan
  $saida = & powershell -NoProfile -ExecutionPolicy Bypass -File $agente -Teste 2>&1 | Out-String
  Diz $saida.Trim()
  if ($LASTEXITCODE -eq 0) { $passou = $true; break }
}
if (-not $passou) { throw 'O teste de leitura do relógio falhou (veja as mensagens acima).' }

# ---- 5. Tarefa agendada ----
$acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$agente`""
$gatilho = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
$conta = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$ajustes = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $NomeTarefa -Action $acao -Trigger $gatilho -Principal $conta -Settings $ajustes -Force | Out-Null
Diz "Tarefa '$NomeTarefa' criada (a cada 5 minutos)." Green

Diz 'Enviando as batidas dos últimos 40 dias para o app (primeira vez pode levar 1 minuto)...' Cyan
$saida = & powershell -NoProfile -ExecutionPolicy Bypass -File $agente 2>&1 | Out-String
Diz $saida.Trim()
if ($LASTEXITCODE -ne 0) { throw 'O primeiro envio falhou (veja a mensagem acima).' }

Fim $true
