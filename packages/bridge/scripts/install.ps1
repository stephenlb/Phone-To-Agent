# Installs or updates Phone to Agent on Windows for the current user, in ~\.phone-to-agent.
# https://github.com/stephenlb/Phone-To-Agent
#
#   irm https://stephenlb.github.io/Phone-To-Agent/install.ps1 | iex
#
# Works in the PowerShell 5.1 that comes with Windows. ASCII only, because that version misreads the rest.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # it makes downloads many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 # TLS 1.2

  $site = if ($env:P2A_SITE) { $env:P2A_SITE } else { 'https://stephenlb.github.io/Phone-To-Agent' }
  $root = Join-Path $HOME '.phone-to-agent'
  $private = Join-Path $root 'node'

  # The path of node.exe, if it is recent enough and has npm. Blocks has no version for ARM, and
  # Windows on ARM runs the one for x64, but only with a Node.js for x64.
  function Test-Node($command) {
    if (-not (Get-Command $command -CommandType Application -ErrorAction SilentlyContinue)) { return }
    $check = 'const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number);' +
      'if(process.arch===String.fromCharCode(120,54,52)&&(a>22||(a===22&&b>=18)))console.log(process.execPath)'
    $path = & $command -e $check
    if ($path -and (Test-Path (Join-Path (Split-Path $path) 'node_modules\npm\bin\npm-cli.js'))) { return $path }
  }

  # A private copy of Node.js, checked against the checksum that nodejs.org publishes.
  function Get-Node {
    Write-Host 'Getting Node.js...'
    $base = 'https://nodejs.org/dist/latest-v24.x'
    $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
    if ($sums -notmatch '(?m)^([0-9a-f]{64})\s+(node-v[0-9.]+-win-x64\.zip)\s*$') { throw 'Could not find Node.js on nodejs.org.' }
    $sum, $name = $Matches[1], $Matches[2]
    New-Item -ItemType Directory -Force $private | Out-Null
    $archive = Join-Path $root 'node-download.zip'
    Invoke-WebRequest -UseBasicParsing "$base/$name" -OutFile $archive
    if ((Get-FileHash $archive -Algorithm SHA256).Hash -ne $sum) { throw 'The download of Node.js is damaged. Please try again.' }
    # The one in Windows; another "tar" in the PATH may not read zip files.
    & "$env:SystemRoot\System32\tar.exe" -xf $archive -C $private --strip-components 1
    if ($LASTEXITCODE) { throw 'Could not unpack Node.js.' }
    Remove-Item $archive
  }

  if (-not [Environment]::Is64BitOperatingSystem) { throw 'Phone to Agent needs a 64-bit Windows.' }
  $identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if ($identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Note: this window has administrator rights, so your agents get them too until you next log in.'
    Write-Host 'They are not needed. To avoid that, run this in a normal PowerShell window instead.'
  }

  New-Item -ItemType Directory -Force $root | Out-Null
  $node = Test-Node (Join-Path $private 'node.exe')
  if (-not $node) { $node = Test-Node 'node' }
  if (-not $node) {
    Get-Node
    $node = Test-Node (Join-Path $private 'node.exe')
    if (-not $node) { throw 'Node.js does not run on this computer. Install version 22.18 or later: https://nodejs.org' }
  }

  Write-Host 'Installing Phone to Agent...'
  $env:PATH = "$(Split-Path $node);$env:PATH"
  $app = Join-Path $root 'app'
  New-Item -ItemType Directory -Force $app | Out-Null
  $npm = Join-Path (Split-Path $node) 'node_modules\npm\bin\npm-cli.js'
  # npm does not look for a new version at an address that it already installed from.
  $package = "$site/phone-to-agent.tgz?$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
  & $node $npm install --prefix $app --no-audit --no-fund --no-update-notifier --loglevel error $package | Out-Null
  if ($LASTEXITCODE) { throw 'Could not install Phone to Agent. See above for the reason.' }

  & $node (Join-Path $app 'node_modules\phone-to-agent\dist\cli.js') install
  if ($LASTEXITCODE) { throw 'The installation did not finish. See above for the reason.' }
}
