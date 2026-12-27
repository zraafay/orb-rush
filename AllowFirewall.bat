@echo off
setlocal
title Orb Rush - Allow through Windows Firewall

rem Run this file with "Run as administrator" if phones cannot connect.
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  This helper needs administrator rights.
  echo  Right-click AllowFirewall.bat and choose "Run as administrator".
  echo.
  pause
  exit /b 1
)

netsh advfirewall firewall show rule name="Orb Rush LAN Server" >nul 2>&1
if not errorlevel 1 (
  echo Firewall rule "Orb Rush LAN Server" already exists.
) else (
  netsh advfirewall firewall add rule name="Orb Rush LAN Server" dir=in action=allow protocol=TCP localport=3000-3020 profile=private,domain >nul
  if errorlevel 1 (
    echo Could not add the firewall rule. You can allow Node.js in the Windows Firewall prompt instead.
  ) else (
    echo Firewall rule added: TCP ports 3000-3020 allowed on private and domain networks.
  )
)
echo.
pause
