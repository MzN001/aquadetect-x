# Stores an Anthropic API key in backend/.env (git-ignored) so the two agents can reason with Claude.
# The key is typed at a hidden prompt and never printed. Restart the backend afterwards.
#   powershell -ExecutionPolicy Bypass -File scripts\set-api-key.ps1

$envFile = Join-Path $PSScriptRoot "..\backend\.env"
$secure = Read-Host "Paste your Anthropic API key (input is hidden)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
if (-not $key) {
    Write-Host "No key entered; nothing changed."
    exit 1
}
$lines = @()
if (Test-Path $envFile) {
    $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^\s*ANTHROPIC_API_KEY\s*=' })
}
$lines += "ANTHROPIC_API_KEY=$key"
Set-Content -Path $envFile -Value $lines -Encoding ascii
$key = $null
Write-Host "Saved to backend/.env (git-ignored). Tell Claude: key added."
