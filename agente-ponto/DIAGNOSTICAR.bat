@echo off
rem Testa a comunicacao com o relogio. Nao instala nada. Grava DIAGNOSTICO.txt nesta pasta.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0diagnostico.ps1"
echo.
echo  Pronto. Avise o Makario.
pause
