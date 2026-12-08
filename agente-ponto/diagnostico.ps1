# Diagnóstico do relógio de ponto: só lê, não instala nem altera nada. Grava DIAGNOSTICO.txt ao lado.
param([string]$Ip = '192.168.15.199', [int]$Porta = 443)
$saida = Join-Path $PSScriptRoot 'DIAGNOSTICO.txt'
Set-Content $saida "Diagnostico $(Get-Date -Format 'dd/MM/yyyy HH:mm:ss') - PC $env:COMPUTERNAME - alvo ${Ip}:$Porta" -Encoding UTF8
function Diz($t) { $t = [string]$t -replace '("session"\s*:\s*")[^"]+', '$1***'; Write-Host $t; Add-Content $saida $t -Encoding UTF8 }

Diz "`n--- 1. Porta TCP"
$c = New-Object Net.Sockets.TcpClient
try { $ok = $c.ConnectAsync($Ip, $Porta).Wait(5000); Diz "conectou: $($ok -and $c.Connected)" } catch { Diz "falhou: $($_.Exception.InnerException.Message)" }
$c.Close()

Diz "`n--- 2. TLS"
foreach ($p in 'Tls12','Tls11','Tls') {
  $c = New-Object Net.Sockets.TcpClient
  try {
    $c.Connect($Ip, $Porta); $c.ReceiveTimeout = 8000; $c.SendTimeout = 8000
    $s = New-Object Net.Security.SslStream($c.GetStream(), $false, [Net.Security.RemoteCertificateValidationCallback]{ $true })
    $s.AuthenticateAsClient($Ip, $null, [Security.Authentication.SslProtocols]$p, $false)
    Diz "$p OK - cifra $($s.CipherAlgorithm) $($s.CipherStrength) - certificado $($s.RemoteCertificate.Subject)"
  } catch { Diz "$p falhou: $($_.Exception.Message) $($_.Exception.InnerException.Message)" }
  $c.Close()
}

Diz "`n--- 3. Login com curl (usuario/senha padrao)"
$corpo = Join-Path $env:TEMP 'diag-login.json'
[IO.File]::WriteAllText($corpo, '{"login":"admin","password":"admin"}')
if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
  foreach ($url in "https://${Ip}:$Porta/login.fcgi", "http://$Ip/login.fcgi") {
    Diz "> $url"
    & curl.exe -k -v -m 15 -H "Content-Type: application/json" -H "Expect:" --data "@$corpo" $url 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -and $_ -ne 'System.Management.Automation.RemoteException' } | ForEach-Object { Diz $_ }
  }
} else { Diz 'curl.exe nao existe neste Windows' }

Diz "`n--- 4. Login pelo PowerShell"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]'Tls12,Tls11,Tls'
[Net.ServicePointManager]::Expect100Continue = $false
Add-Type @"
using System.Net; using System.Net.Security; using System.Security.Cryptography.X509Certificates;
public static class DiagCert { public static void Ativar() { ServicePointManager.ServerCertificateValidationCallback = delegate(object s, X509Certificate c, X509Chain ch, SslPolicyErrors e) { return true; }; } }
"@
[DiagCert]::Ativar()
try {
  $r = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "https://${Ip}:$Porta/login.fcgi" -Body ([IO.File]::ReadAllBytes($corpo)) -ContentType 'application/json' -TimeoutSec 15
  $txt = if ($r.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($r.Content) } else { [string]$r.Content }
  Diz "status $($r.StatusCode): $txt"
} catch {
  Diz "falhou: $($_.Exception.Message) | $($_.Exception.InnerException.Message)"
  if ($_.Exception.Response) { Diz "status $([int]$_.Exception.Response.StatusCode): $((New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd())" }
}
Remove-Item $corpo -ErrorAction SilentlyContinue
Diz "`n--- FIM"
