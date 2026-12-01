@echo off
rem Instalador do Agente do Ponto - dois cliques neste arquivo.
rem Copia o pacote para uma pasta local (o Google Drive pode nao aparecer para o administrador),
rem pede permissao de administrador, instala e devolve o resultado para a pasta do Drive.
setlocal
set "ORIGEM=%~dp0"
set "LOCAL=%PUBLIC%\InstaladorAgentePonto"
if exist "%LOCAL%" rmdir /s /q "%LOCAL%"
mkdir "%LOCAL%"
copy /y "%ORIGEM%ponto-agente.ps1" "%LOCAL%\" >nul
copy /y "%ORIGEM%instalar.ps1" "%LOCAL%\" >nul
if exist "%ORIGEM%config-inicial.json" copy /y "%ORIGEM%config-inicial.json" "%LOCAL%\" >nul

echo.
echo  ============================================================
echo   INSTALANDO O AGENTE DO PONTO
echo   Vai abrir uma janela perguntando se permite alteracoes.
echo   Clique em SIM.
echo  ============================================================
echo.
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','%LOCAL%\instalar.ps1'"

if exist "%LOCAL%\RESULTADO-INSTALACAO.txt" copy /y "%LOCAL%\RESULTADO-INSTALACAO.txt" "%ORIGEM%" >nul
if exist "%LOCAL%\INSTALADO-OK" (
  if exist "%ORIGEM%config-inicial.json" del /q "%ORIGEM%config-inicial.json"
  echo  Instalacao concluida. Pode fechar esta janela.
) else (
  echo  A instalacao nao terminou. Envie uma foto da tela ao Makario.
)
rmdir /s /q "%LOCAL%"
echo.
pause
