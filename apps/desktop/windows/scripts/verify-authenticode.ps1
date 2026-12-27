param(
  [Parameter(Mandatory = $true)]
  [string] $Executable
)

$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Executable -ErrorAction Stop
if (-not $file.Name.EndsWith('-x64.exe', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Unexpected installer name'
}

$signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate) {
  throw "Installer has no valid trusted Authenticode signature: $($signature.Status)"
}
if (-not $signature.TimeStamperCertificate) {
  throw 'Installer has no trusted timestamp'
}

. (Join-Path $PSScriptRoot 'assert-publisher-organization.ps1')
Assert-PepperPublisherOrganization -SubjectNameDer $signature.SignerCertificate.SubjectName.RawData
Write-Host 'Verified trusted Friendly Ventures LLC Authenticode publisher and timestamp'
