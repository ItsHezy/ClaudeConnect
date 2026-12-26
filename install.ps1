# Loads the newest Claude Connect and sets it up on this PC. In PowerShell:
#   irm https://raw.githubusercontent.com/ItsHezy/ClaudeConnect/main/install.ps1 | iex
# It asks before it changes anything. What it does is in setup.mjs.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Drawing the bar makes downloads slow in Windows PowerShell.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  function Test-Node {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $false }
    return [version](node -p 'process.versions.node') -ge [version]'22.13'
  }
  if (-not (Test-Node)) {
    Write-Host 'Claude Connect needs Node.js 22.13 or newer (https://nodejs.org).'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host 'Install it, open a new terminal and run this again.'; return }
    if ((Read-Host 'Install Node.js now with winget? [Y/n]') -match '^[nN]') { return }
    winget install --id OpenJS.NodeJS.LTS --exact --source winget
    # This window does not know the new path yet.
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (Test-Node)) { Write-Host 'Open a new terminal and run this again.'; return }
  }

  $from = if ($env:CLAUDE_CONNECT_ZIP) { $env:CLAUDE_CONNECT_ZIP } else { 'https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect-pc.zip' }
  $zip = Join-Path ([IO.Path]::GetTempPath()) "claude-connect-$PID.zip"
  $to = Join-Path $env:USERPROFILE '.claude-connect\setup'
  Write-Host 'Loading Claude Connect...'
  try {
    Invoke-WebRequest $from -OutFile $zip -UseBasicParsing
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    Expand-Archive $zip $to -Force
  } finally {
    if (Test-Path $zip) { Remove-Item $zip }
  }
  node (Join-Path $to 'setup.mjs')
}
