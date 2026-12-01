@echo off
setlocal
set "VFX_SERVICE_SCRIPT=%~dp0Install-VfxService.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$ErrorActionPreference='Stop'; $identity=[Security.Principal.WindowsIdentity]::GetCurrent(); if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this batch file as administrator.' }; if (-not (Get-Service -Name VfxTemplateLibrary -ErrorAction SilentlyContinue)) { & $env:VFX_SERVICE_SCRIPT }; Start-Service -Name VfxTemplateLibrary; Get-Service -Name VfxTemplateLibrary | Format-Table Status,Name -AutoSize"
set "VFX_INSTALL_EXIT=%ERRORLEVEL%"
pause
exit /b %VFX_INSTALL_EXIT%
