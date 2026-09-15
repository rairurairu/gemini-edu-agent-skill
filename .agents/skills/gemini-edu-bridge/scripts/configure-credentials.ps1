$ErrorActionPreference = "Stop"

$base = Join-Path $env:USERPROFILE ".gemini-edu-bridge"
$directory = Join-Path $base "credentials"
$path = Join-Path $directory "hkust.json"

New-Item -ItemType Directory -Path $directory -Force | Out-Null
$email = Read-Host "HKUST email"
$password = Read-Host "HKUST password" -AsSecureString
$encrypted = ConvertFrom-SecureString -SecureString $password
@{
  email = $email
  password = $encrypted
} | ConvertTo-Json | Set-Content -LiteralPath $path -Encoding UTF8

Write-Output "HKUST credentials configured at $path"
