@echo off
setlocal
cd /d "%~dp0"
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo C# compiler not found
  exit /b 1
)
rem copy WebView2 managed DLLs from wv2\ into tools\ if needed
if exist "wv2\Microsoft.Web.WebView2.Core.dll" (
  if not exist "Microsoft.Web.WebView2.Core.dll" copy /Y "wv2\Microsoft.Web.WebView2.Core.dll" . >nul
)
if exist "wv2\Microsoft.Web.WebView2.WinForms.dll" (
  if not exist "Microsoft.Web.WebView2.WinForms.dll" copy /Y "wv2\Microsoft.Web.WebView2.WinForms.dll" . >nul
)
if not exist "Microsoft.Web.WebView2.Core.dll" (
  echo WebView2 DLLs missing. Download NuGet Microsoft.Web.WebView2 and extract Core/WinForms DLLs into this folder or wv2\ folder.
  exit /b 1
)
"%CSC%" /target:winexe /out:"wbclient-shell.exe" /r:"Microsoft.Web.WebView2.Core.dll" /r:"Microsoft.Web.WebView2.WinForms.dll" /r:System.Windows.Forms.dll /r:System.Drawing.dll "wbclient-shell.cs"
if errorlevel 1 (
  echo build failed
  exit /b 1
)
echo built wbclient-shell.exe
endlocal
