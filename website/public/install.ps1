# Installs Pinrail on Windows, in Windows PowerShell 5.1 or PowerShell 7:
#
#   irm https://pinrail.dev/install.ps1 | iex
#
# It installs the desktop app for the current user and the `pinrail` CLI in
# %USERPROFILE%\.local\bin. With -Server, it installs only what a server
# needs to be reached without SSH: the Pinrail host, the CLI, and a
# scheduled task that starts the host when Windows starts. Running it again
# upgrades an existing installation.
#
# To pass options, run it as a script block:
#
#   & ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server

param(
  [string]$Version = $env:PINRAIL_VERSION,
  [switch]$Server,
  [switch]$DryRun,
  [switch]$Help
)

$Repo = 'forgeplane/pinrail'
$DocsUrl = 'https://pinrail.dev/docs/getting-started/install/'
# where the app installs the host on a Windows server over SSH, so that
# the app and this script upgrade and remove the same installation
$ServerDir = Join-Path $env:LOCALAPPDATA 'dev.pinrail.desktop\bin'
$CliDir = Join-Path $env:USERPROFILE '.local\bin'

function Say([string]$Text) { Write-Host $Text }

function Warn([string]$Text) { Write-Warning $Text }

# Stops the script without closing the window it runs in, as `exit` would
# when the script runs through Invoke-Expression.
function Fail([string]$Text) { throw "pinrail-install: $Text" }

function Show-Usage {
  @'
Install Pinrail (desktop app and `pinrail` CLI) on Windows.

Usage:
  irm https://pinrail.dev/install.ps1 | iex
  & ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) [OPTIONS]

Options:
  -Version <ver>  Install a specific release (for example 0.8.0 or v0.8.0)
  -Server         Install the Pinrail host, the CLI, and a scheduled task that
                  starts the host when Windows starts, for a machine you pair
                  with a code instead of SSH. Needs an administrator.
  -DryRun         Show what would be downloaded and installed without making changes
  -Help           Show this help message

Environment variables:
  PINRAIL_VERSION        Same as -Version
  PINRAIL_RELEASES_BASE  Override the release download base URL

Uninstall:
  The app:  Settings > Apps > Installed apps > Pinrail > Uninstall
  -Server:  pinrail-host service remove; pinrail-host stop, then remove the
            firewall rules named "Pinrail host (TCP <port>)", and delete
            %LOCALAPPDATA%\dev.pinrail.desktop\bin and
            %USERPROFILE%\.local\bin\pinrail.exe

More details: https://pinrail.dev/docs/getting-started/install/
'@
}

# The release's machine name for this computer's processor: x64 or arm64.
function Get-Arch {
  $raw = $env:PINRAIL_ARCH
  if (-not $raw) {
    # the machine's own value: in a PowerShell that Windows on ARM runs
    # emulated, the process and .NET both report x64
    $key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
    $raw = (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).PROCESSOR_ARCHITECTURE
  }
  if (-not $raw) { $raw = $env:PROCESSOR_ARCHITECTURE }
  switch -Regex ($raw) {
    '^(X64|AMD64|x86_64)$' { return 'x64' }
    '^(Arm64|ARM64|aarch64)$' { return 'arm64' }
    default { Fail "Pinrail does not support this processor ($raw) on Windows" }
  }
}

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-Url([string]$Url, [string]$OutFile) {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile
  } catch {
    Fail "failed to download ${Url}: $($_.Exception.Message)"
  }
}

# The names and SHA-256 hashes SHA256SUMS lists, as a hashtable.
function Read-Sums([string]$Path) {
  $sums = @{}
  foreach ($line in Get-Content -LiteralPath $Path) {
    $fields = $line.Trim() -split '\s+', 2
    if ($fields.Count -eq 2) {
      $sums[$fields[1].TrimStart('*')] = $fields[0].ToLowerInvariant()
    }
  }
  $sums
}

function Get-Verified([string]$BaseUrl, $Sums, [string]$Asset, [string]$OutFile) {
  $expected = $Sums[$Asset]
  if (-not $expected) { Fail "checksum for $Asset not found in SHA256SUMS" }
  Say "Downloading $Asset..."
  Get-Url "$BaseUrl/$Asset" $OutFile
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $OutFile).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    Fail "checksum mismatch for $Asset (expected $expected, got $actual)"
  }
  Say "Verified SHA-256 for $Asset."
}

# Whether the program at $Path is Pinrail's CLI.
function Test-PinrailCli([string]$Path) {
  try {
    $out = & $Path --version 2>$null
    return ($LASTEXITCODE -eq 0) -and ([string]$out -like 'pinrail *')
  } catch {
    return $false
  }
}

# Moves the file or folder at $Path into the folder $Aside, if it exists.
# Windows refuses to delete or overwrite a program that runs, such as the
# CLI an agent waits in, but lets it be moved on the same drive.
function Move-Aside([string]$Path, [string]$Aside) {
  if (Test-Path -LiteralPath $Path) {
    New-Item -ItemType Directory -Force -Path $Aside | Out-Null
    Move-Item -LiteralPath $Path -Destination $Aside
  }
}

# Deletes the folders named $Filter in $Dir that earlier runs moved old
# programs into, except those whose programs still run.
function Clear-Aside([string]$Dir, [string]$Filter) {
  if (Test-Path -LiteralPath $Dir) {
    Get-ChildItem -LiteralPath $Dir -Filter $Filter -Directory -Force |
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# Copies the CLI at $Source to %USERPROFILE%\.local\bin\pinrail.exe, unless
# a program there is not Pinrail's, and puts that folder on the user's
# PATH. The CLI there before goes into the folder $Aside. Returns whether
# it copied it.
function Install-Cli([string]$Source, [string]$Aside) {
  $target = Join-Path $CliDir 'pinrail.exe'
  if ((Test-Path -LiteralPath $target) -and -not (Test-PinrailCli $target)) {
    Warn "left $target as it is; $Source is the pinrail this script installed"
    return $false
  }
  New-Item -ItemType Directory -Force -Path $CliDir | Out-Null
  Move-Aside $target $Aside
  Copy-Item -LiteralPath $Source -Destination $target
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  $path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  $all = [Environment]::ExpandEnvironmentVariables($path) + ';' +
    [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (($all -split ';' | ForEach-Object { $_.TrimEnd('\') }) -notcontains $CliDir) {
    $key.SetValue('Path', (@($path.TrimEnd(';'), $CliDir) -ne '') -join ';', 'ExpandString')
    # tells running programs, such as Explorer, that the PATH changed
    [Environment]::SetEnvironmentVariable('PinrailRefresh', '1', 'User')
    [Environment]::SetEnvironmentVariable('PinrailRefresh', $null, 'User')
    Say "Added $CliDir to your PATH. Open a new terminal to use it."
  }
  return $true
}

function Install-App([string]$BaseUrl, [string]$Arch, [string]$Temp) {
  $asset = "pinrail-app-$Arch.exe"
  $appDir = Join-Path $env:LOCALAPPDATA 'Pinrail'
  if ($DryRun) {
    Say "[dry-run] OS: Windows ($Arch)"
    Say "[dry-run] Checksums: $BaseUrl/SHA256SUMS"
    Say "[dry-run] Download:  $BaseUrl/$asset"
    Say "[dry-run] Install:   $appDir, for the current user"
    Say "[dry-run] CLI:       $CliDir\pinrail.exe"
    return
  }
  $sums = Read-Sums (Join-Path $Temp 'SHA256SUMS')
  $installer = Join-Path $Temp $asset
  Get-Verified $BaseUrl $sums $asset $installer
  Say 'Running the installer...'
  $run = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
  if ($run.ExitCode -ne 0) { Fail "the installer exited with code $($run.ExitCode)" }
  $cli = Join-Path $appDir 'pinrail-cli.exe'
  if (-not (Test-Path -LiteralPath $cli)) { Fail "the installer did not install $cli" }
  Clear-Aside $CliDir '.pinrail-old*'
  $aside = Join-Path $CliDir ('.pinrail-old.' + [Guid]::NewGuid().ToString('N'))
  $copied = Install-Cli $cli $aside
  Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
  Say ''
  Say "Pinrail installed to $appDir"
  if ($copied) { Say "CLI installed at $CliDir\pinrail.exe" }
  Say ''
  Say 'Next: open Pinrail from the Start menu to finish setup.'
  Say 'Uninstall: Settings > Apps > Installed apps > Pinrail > Uninstall'
}

function Install-Server([string]$BaseUrl, [string]$Arch, [string]$Temp) {
  $target = if ($Arch -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
  if ($DryRun) {
    Say "[dry-run] OS: Windows ($Arch), server"
    Say "[dry-run] Checksums: $BaseUrl/SHA256SUMS"
    Say "[dry-run] Download:  $BaseUrl/pinrail-host-<version>-$target.zip"
    Say "[dry-run] Install:   $ServerDir\pinrail-host.exe and $ServerDir\pinrail.exe"
    Say "[dry-run] CLI:       $CliDir\pinrail.exe"
    Say '[dry-run] Task:      pinrail-host service install'
    return
  }
  $sums = Read-Sums (Join-Path $Temp 'SHA256SUMS')
  # the archive's name holds the release's version, which SHA256SUMS lists
  $pattern = '^pinrail-host-.*-' + [regex]::Escape($target) + '\.zip$'
  $asset = $sums.Keys | Where-Object { $_ -match $pattern } | Select-Object -First 1
  if (-not $asset) { Fail "this release has no Pinrail host for $target" }
  $zip = Join-Path $Temp $asset
  Get-Verified $BaseUrl $sums $asset $zip

  $unpacked = Join-Path $Temp 'host'
  Expand-Archive -LiteralPath $zip -DestinationPath $unpacked
  foreach ($program in 'pinrail-host.exe', 'pinrail.exe') {
    $path = Join-Path $unpacked $program
    if (-not (Test-Path -LiteralPath $path)) { Fail "the archive did not contain $program" }
    & $path --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "the $program in the archive does not run on this machine" }
  }
  # the old programs go aside first, as the app's own install moves them:
  # its SSH link runs pinrail-host.exe while it is connected
  New-Item -ItemType Directory -Force -Path $ServerDir | Out-Null
  Clear-Aside $ServerDir '.install.*'
  $old = Join-Path $ServerDir ('.install.' + [Guid]::NewGuid().ToString('N'))
  foreach ($name in 'pinrail-host.exe', 'pinrail.exe', 'conpty') {
    Move-Aside (Join-Path $ServerDir $name) $old
    $source = Join-Path $unpacked $name
    if (Test-Path -LiteralPath $source) {
      Move-Item -LiteralPath $source -Destination (Join-Path $ServerDir $name)
    }
  }
  $copied = Install-Cli (Join-Path $ServerDir 'pinrail.exe') (Join-Path $old 'cli')
  Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
  $hostExe = Join-Path $ServerDir 'pinrail-host.exe'
  Say ''
  Say "Pinrail host installed to $ServerDir"
  & $hostExe service install
  if ($LASTEXITCODE -ne 0) { Fail 'could not install the task that starts the Pinrail host' }
  Say ''
  Say 'To pair this machine with Pinrail on your computer, run:'
  Say ''
  Say "  & `"$hostExe`" pair-code"
  Say ''
  Say 'It prints a link to paste into Pinrail, in Settings > Hosts > Add a server > Pair with a code.'
  $remove = "`"$ServerDir`""
  if ($copied) { $remove += ", `"$CliDir\pinrail.exe`"" }
  Say ("Uninstall: & `"$hostExe`" service remove; & `"$hostExe`" stop; " +
    "Get-NetFirewallRule -DisplayName 'Pinrail host (TCP *)' -ErrorAction SilentlyContinue | " +
    "Remove-NetFirewallRule; Remove-Item -Recurse -Force $remove")
}

function Install-Pinrail {
  # set here, so that they end with the function: through Invoke-Expression,
  # the script runs in the person's own session
  $ErrorActionPreference = 'Stop'
  # Invoke-WebRequest is much slower while it draws its progress bar
  $ProgressPreference = 'SilentlyContinue'
  if ($Help) {
    Show-Usage
    return
  }
  if ($env:PINRAIL_RELEASES_BASE) {
    $baseUrl = $env:PINRAIL_RELEASES_BASE.TrimEnd('/')
  } elseif ($Version) {
    $baseUrl = "https://github.com/$Repo/releases/download/v$($Version.TrimStart('v'))"
  } else {
    $baseUrl = "https://github.com/$Repo/releases/latest/download"
  }
  $arch = Get-Arch
  # the scheduled task runs while nobody is logged in, which only an
  # administrator can set up; nothing is downloaded without it
  if ($Server -and -not $DryRun -and -not (Test-Administrator)) {
    Fail ('installing the task that starts the Pinrail host when Windows starts needs an ' +
      'administrator. Run this again in PowerShell opened as an administrator.')
  }
  Say 'Pinrail installer'
  Say ''
  # Windows PowerShell 5.1 may not offer TLS 1.2 by default
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor
    [Net.SecurityProtocolType]::Tls12

  $temp = $null
  try {
    if (-not $DryRun) {
      $temp = Join-Path ([IO.Path]::GetTempPath()) ('pinrail-install-' + [Guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $temp | Out-Null
      Say 'Fetching SHA256SUMS...'
      Get-Url "$baseUrl/SHA256SUMS" (Join-Path $temp 'SHA256SUMS')
    }
    if ($Server) {
      Install-Server $baseUrl $arch $temp
    } else {
      Install-App $baseUrl $arch $temp
    }
  } finally {
    if ($temp) { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Say "Docs: $DocsUrl"
}

Install-Pinrail
