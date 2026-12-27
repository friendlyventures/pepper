# Exercise a real public update in a disposable, signed-out profile.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable hosted runner' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$base = Join-Path $env:RUNNER_TEMP 'base.exe'
$offer = Get-Content -Raw "$env:RUNNER_TEMP\update.json" | ConvertFrom-Json
$expectedHash = [BitConverter]::ToString([Convert]::FromBase64String($offer.sha512)).Replace('-', '')
$cache = "$env:LOCALAPPDATA\pepper-windows-updater\installer.exe"
$install = Start-Process -FilePath $base -ArgumentList '/S' -Wait -PassThru
if ($install.ExitCode -or (Get-FileHash $cache).Hash -ne (Get-FileHash $base).Hash) { throw 'Base install failed' }

$exe = (Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter Pepper.exe | Select-Object -First 1).FullName
$app = Start-Process -FilePath $exe -ArgumentList '--force-renderer-accessibility' -PassThru
$label = "Update to Pepper $($offer.version) and restart"
$condition = [System.Windows.Automation.PropertyCondition]::new(
  [System.Windows.Automation.AutomationElement]::NameProperty, $label)
$deadline = (Get-Date).AddSeconds(100)
$button = $null
while (!$button -and (Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $app.Refresh()
  if ($app.HasExited) { throw 'Prior version exited unexpectedly' }
  if ($app.MainWindowHandle -eq 0) { continue }
  $window = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
  $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
if (!$button) { throw "Missing signed offer in title bar ($label)" }
$sentinel = "$env:APPDATA\Pepper\upgrade-test.txt"
$value = [Guid]::NewGuid().ToString()
Set-Content -LiteralPath $sentinel -Value $value
Write-Host "Invoking $label"
$null = (New-Object -ComObject WScript.Shell).AppActivate($app.Id)
$button.SetFocus()
$button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
if (!$app.WaitForExit(240000)) { throw 'Updater did not quit for install' }

$deadline = (Get-Date).AddSeconds(120)
do {
  Start-Sleep -Seconds 2
  $new = Get-Process -Name Pepper -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
} until ($new -or (Get-Date) -ge $deadline)
if (!$new) { throw 'Updated app did not relaunch' }
if ((Get-Content -LiteralPath $sentinel) -ne $value) { throw 'Local profile was removed' }
if ((Get-FileHash -Algorithm SHA512 $cache).Hash -ne $expectedHash) { throw 'Installed cache differs from signed offer' }
& "$PSScriptRoot\verify-install.ps1" -Executable $exe
Write-Host "Verified $($offer.version), preserved profile marker, signed update cache, shortcuts and protocol"
