# Starts the background service of Claude Connect when the user signs in to Windows.
#   powershell -File autostart.ps1        puts the shortcut into the startup folder
#   powershell -File autostart.ps1 off    removes it
# Run it in a normal terminal. Programs inside the Claude desktop app only write to a private copy of AppData.
param([ValidateSet('on', 'off')][string]$To = 'on')
$ErrorActionPreference = 'Stop'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Claude Connect.lnk'

if ($To -eq 'off') {
  if (Test-Path $link) { Remove-Item $link }
  'Autostart is off.'
  exit
}

$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$keeper = Join-Path $HOME '.claude\skills\text-me\keeper.mjs'
if (-not (Test-Path $keeper)) { throw "Not found: $keeper" }

$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe' # Runs it without a window.
$s.Arguments = "--headless `"$node`" `"$keeper`""
$s.WorkingDirectory = $HOME
$s.Description = 'Claude Connect: macht diesen PC vom Handy aus erreichbar'
$s.Save()
"Autostart is on: $link"
