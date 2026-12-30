# Run after the per-user NSIS install or verified in-place update on the Windows runner.
param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
$guid = '7941aec9-41be-500f-958a-b01980a0188d'
$install = Get-ItemProperty "HKCU:\Software\$guid"
if ((Join-Path $install.InstallLocation 'Pepper.exe') -ne $Executable -or $install.ShortcutName -ne 'Pepper') {
  throw 'Unexpected per-user Pepper installation'
}
$uninstall = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$version = (Get-Content -Raw "$PSScriptRoot\..\package.json" | ConvertFrom-Json).version
if ($uninstall.DisplayVersion -ne $version) { throw 'Unexpected Pepper uninstall registration' }
$protocol = Get-Item 'HKCU:\Software\Classes\pepper'
if ($protocol.GetValueNames() -notcontains 'URL Protocol' -or
    $protocol.OpenSubKey('shell\open\command').GetValue('') -ne ('"' + $Executable + '" -- "%1"')) {
  throw 'Invalid Pepper protocol registration'
}
$shortcuts = New-Object -ComObject WScript.Shell
$shell = New-Object -ComObject Shell.Application
foreach ($folder in 'Programs', 'DesktopDirectory') {
  $link = Join-Path ([Environment]::GetFolderPath($folder)) 'Pepper.lnk'
  if (!(Test-Path -LiteralPath $link) -or $shortcuts.CreateShortcut($link).TargetPath -ne $Executable) {
    throw "Missing or misdirected Pepper shortcut in $folder"
  }
  $shortcut = $shell.NameSpace([Environment]::GetFolderPath($folder)).ParseName('Pepper.lnk')
  if ($shortcut.ExtendedProperty('System.AppUserModel.ID') -ne 'com.friendlyventures.pepper') {
    throw "Missing Pepper notification identity in $folder"
  }
}
