@echo off
setlocal
pushd "%~dp0" || exit /b 1
for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%i"
call "%VS%\Common7\Tools\VsDevCmd.bat" -arch=x64 || exit /b 1
set "api=..\node_modules\node-api-headers"
lib.exe /nologo /machine:x64 /def:"%api%\def\js_native_api.def" /out:js_native_api.lib || exit /b 1
lib.exe /nologo /machine:x64 /def:"%api%\def\node_api.def" /out:node_api.lib || exit /b 1
cl.exe /nologo /std:c++20 /permissive- /EHsc /utf-8 /W4 /O2 /MT /guard:cf /LD /DUNICODE /D_UNICODE /I"%api%\include" addon.cpp /link /out:pepper-outgoing.node /guard:cf /delayload:node.exe delayimp.lib js_native_api.lib node_api.lib user32.lib windowsapp.lib shell32.lib || exit /b 1
popd
