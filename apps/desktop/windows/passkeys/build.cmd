@echo off
setlocal
pushd "%~dp0" || exit /b 1
rem Run in the x64 Visual Studio developer command prompt with the Windows 11 SDK.
rem windows-2025 can have pre-v9 headers. Pin Microsoft's public declarations
rem separately from the OS DLL, which is always loaded from System32 at runtime.
set "rev=ef82c157125a0490e05f6ea82a7adb1b8e1bad08"
set "sha=da82d5be6b90a2706185ae44ad93649bcefc0f89c97ab930ec4e6f0abb7b2283"
if not exist .sdk mkdir .sdk || goto fail
if not exist .sdk\webauthn-%rev%.h (
    curl.exe -fsSL --retry 3 https://raw.githubusercontent.com/microsoft/webauthn/%rev%/webauthn.h -o .sdk\webauthn-%rev%.tmp || goto fail
    move /y .sdk\webauthn-%rev%.tmp .sdk\webauthn-%rev%.h >nul || goto fail
)
powershell.exe -NoProfile -NonInteractive -Command "if ((Get-FileHash .sdk\webauthn-%rev%.h -Algorithm SHA256 -ErrorAction Stop).Hash -ne '%sha%') { throw 'WebAuthn header checksum mismatch' }" || goto fail
copy /y .sdk\webauthn-%rev%.h .sdk\webauthn.h >nul || goto fail
cl.exe /nologo /std:c++20 /permissive- /EHsc /utf-8 /W4 /O2 /MT /guard:cf /DUNICODE /D_UNICODE passkeys.cpp /Fe:pepper-passkeys.exe /link /guard:cf user32.lib crypt32.lib bcrypt.lib runtimeobject.lib onecoreuap.lib
if errorlevel 1 goto fail
pepper-passkeys.exe --self-test
if errorlevel 1 goto fail
popd
exit /b 0
:fail
popd
exit /b 1
