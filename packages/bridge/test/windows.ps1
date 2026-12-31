# For CI: installs on a real Windows, the way users do. There is no Blocks account here, so a stand-in
# takes its place where the bridge has to get online. Changes the machine it runs on.
$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true') { throw 'Only for CI.' }
$root = "$HOME\.phone-to-agent"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Check($what, $ok) { if (-not $ok) { Get-Content "$root\bridge.log" -ErrorAction SilentlyContinue; throw "FAILED: $what" }; Write-Host "ok: $what" }
function Wait-For($what, $test) { for ($i = 0; $i -lt 60; $i++) { if (& $test) { break }; Start-Sleep -Milliseconds 500 }; Check $what (& $test) }
function Get-Bridges { @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -Match '\.phone-to-agent.*(supervise|run --background)') }

$env:P2A_SITE = 'http://127.0.0.1:8098'
$server = Start-Process python -ArgumentList '-m http.server 8098 --bind 127.0.0.1 --directory dist-web' -PassThru -WindowStyle Hidden
Wait-For 'the web server runs' { try { Invoke-WebRequest -UseBasicParsing "$env:P2A_SITE/install.ps1" | Out-Null; $true } catch { $false } }

Write-Host '--- the real Blocks CLI starts, through npx'
$cli = node -e "import('./packages/bridge/src/windows.ts').then(w=>console.log(w.npxOnWindows()))"
node $cli --yes '@blocks-network/cli' --version
Check 'Blocks CLI' ($LASTEXITCODE -eq 0)

# Accepts every registration.
New-Item -ItemType Directory -Force C:\fake | Out-Null
Set-Content C:\fake\blocks.cmd '@exit /b 0'
Set-Content C:\fake\claude.cmd '@exit /b 0'
# Without the Node.js of this machine, so that the installer brings its own.
$old = $env:PATH
$env:PATH = "C:\fake;$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
$env:BLOCKS_API_KEY = 'bk_none'

Write-Host '--- install, in Windows PowerShell 5.1'
$install = "irm $env:P2A_SITE/install.ps1 | iex"
$ErrorActionPreference = 'Continue'
powershell -NoProfile -ExecutionPolicy Bypass -Command $install
$ErrorActionPreference = 'Stop'
Check 'it brought Node.js' (Test-Path "$root\node\node.exe")
Check 'the supervisor runs' ((Get-Bridges | Where-Object CommandLine -Match 'supervise').Count -eq 1)

Write-Host '--- again, with a stand-in for the Blocks network'
$sdk = "$root\app\node_modules\@blocks-network\sdk"
Remove-Item -Recurse -Force $sdk
New-Item -ItemType Directory $sdk | Out-Null
Set-Content "$sdk\package.json" '{"name":"@blocks-network/sdk","type":"module","exports":"./i.js"}'
Set-Content "$sdk\i.js" @'
export const startAgentInstance = async () => {
  setInterval(() => {}, 1000);
  return { pubnub: { addListener: (l) => setTimeout(() => l.status({ category: 'PNConnectedCategory' }), 50), removeListener() {} }, stop: () => console.log('said goodbye') };
};
'@
$p2a = "$root\bin\phone-to-agent.cmd"
& $p2a start
Check 'start' ($LASTEXITCODE -eq 0)
$status = & $p2a status --json | Out-String | ConvertFrom-Json
$status | ConvertTo-Json
Check 'status' ($status.state -eq 'online' -and $status.background -and $status.autostart)
Check 'Claude was found' (@($status.agents | Where-Object id -EQ 'claude').Count -eq 1)
Check 'one supervisor and one bridge' ((Get-Bridges).Count -eq 2)

Write-Host '--- Git Bash understands the command'
& 'C:\Program Files\Git\bin\bash.exe' -c "$($p2a.Replace('\', '/')) agents"
Check 'Git Bash' ($LASTEXITCODE -eq 0)

Write-Host '--- autostart, stop, and the next login'
& $p2a autostart off
Check 'autostart off' (-not (Get-ItemProperty $run).PhoneToAgent)
& $p2a autostart on
$line = (Get-ItemProperty $run).PhoneToAgent
Write-Host $line
& $p2a stop
Check 'it stopped' ((Get-Bridges).Count -eq 0)
Check 'it said goodbye' ((Get-Content "$root\bridge.log" | Out-String) -match 'said goodbye')
$program, $arguments = $line -split ' ', 2
Start-Process $program $arguments
Wait-For 'it is online after a login' { (& $p2a status | Out-String) -match ': online, in the background' }

Write-Host '--- install again, which updates, through Git Bash'
& 'C:\Program Files\Git\bin\bash.exe' -c "sh packages/bridge/scripts/install.sh"
Check 'still one supervisor' ((Get-Bridges | Where-Object CommandLine -Match 'supervise').Count -eq 1)

Write-Host '--- uninstall'
& $p2a uninstall --yes
for ($i = 0; $i -lt 40 -and (Test-Path $root); $i++) { Start-Sleep -Milliseconds 500 }
Get-ChildItem $root -Force -ErrorAction SilentlyContinue | Out-String | Write-Host
Wait-For 'everything is gone' { -not (Test-Path $root) }
Check 'nothing runs' ((Get-Bridges).Count -eq 0)
Wait-For 'no hidden console is left' { @(Get-CimInstance Win32_Process -Filter "Name='conhost.exe'" | Where-Object CommandLine -Match '--headless.*(phone-to-agent|EncodedCommand)').Count -eq 0 }
Check 'nothing starts at login' (-not (Get-ItemProperty $run -ErrorAction SilentlyContinue).PhoneToAgent)
Stop-Process $server
$env:PATH = $old
Write-Host 'All good.'
exit 0
