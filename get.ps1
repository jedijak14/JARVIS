# Jarvis one-line installer for Windows 10 and 11 (stock Windows PowerShell 5.1 and the built-in curl.exe).
#
#   irm https://raw.githubusercontent.com/jedijak14/JARVIS/main/get.ps1 | iex
#
# (or, byte for byte the same thing:)
#   curl.exe -fsSL https://raw.githubusercontent.com/jedijak14/JARVIS/main/get.ps1 | powershell -NoProfile -ExecutionPolicy Bypass -Command -
#
# Downloads the newest published release installer, runs it silently (per user, no admin prompt) and opens Jarvis.
# If this repo has no release of its own yet (404), it says so and prints the build-from-source steps instead of
# leaving a bare 404 behind: get.ps1 is never a download that cannot be served.
# Use curl.exe, not curl: in Windows PowerShell 5.1, curl is an alias for Invoke-WebRequest.
#
# Environment:
#   JARVIS_VERSION   install that release (for example v0.2.12) instead of the latest
#   JARVIS_REPO      GitHub owner/repo to download from (default jedijak14/JARVIS)
#   JARVIS_URL       exact installer URL to use instead
#   JARVIS_NO_OPEN   set to 1 to install without starting Jarvis
#   JARVIS_SOURCE    set to 0 to turn off the build-from-source fallback
#
# Read from stdin, PowerShell runs each complete statement as soon as it has it, so everything sits in one
# script block that closes on the last line: a download cut off halfway through runs nothing. Keep this file
# ASCII; Windows PowerShell reads piped text in the console code page.

# No published build (yet): what actually installs Jarvis from this repo today. Written once, used above.
function global:Show-Source {
  param([string]$repo = $(if ($env:JARVIS_REPO) { $env:JARVIS_REPO } else { 'jedijak14/JARVIS' }))
  Write-Host ''
  Write-Host "No published Jarvis release in $repo yet, so there is nothing to download." -ForegroundColor Yellow
  Write-Host 'Build it from source instead (once, about 15 minutes; then ./build.sh again after each pull):'
  Write-Host ''
  Write-Host '  1. Install Git for Windows, Node.js 22+ and Rust:'
  Write-Host '     winget install --id Git.Git -e ; winget install --id OpenJS.NodeJS.LTS -e ; winget install --id Rustlang.Rustup -e'
  Write-Host '  2. Install the Tauri prerequisites:'
  Write-Host '     winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"'
  Write-Host '     winget install --id Microsoft.EdgeWebView2Runtime -e'
  Write-Host '  3. In Git Bash (not PowerShell: build.sh is a Bash script):'
  Write-Host "     git clone https://github.com/$repo.git && cd JARVIS/showcase/tauri"
  Write-Host '     (cd sidecar && npm ci) && ./build.sh'
  Write-Host ''
  Write-Host "The installer lands in showcase/tauri/src-tauri/target/release/bundle/nsis/."
  Write-Host "Or run the app straight from the build: ./build.sh dev, then src-tauri/target/debug/jarvis.exe"
}

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  # Keep in step with the "Attach to a draft release" step in .github/workflows/release.yml.
  $name = 'Jarvis-windows-x64-setup.exe'
  $repo = if ($env:JARVIS_REPO) { $env:JARVIS_REPO } else { 'jedijak14/JARVIS' }
  $url = $env:JARVIS_URL
  if (-not $url) {
    if ($env:JARVIS_VERSION) { $url = "https://github.com/$repo/releases/download/$($env:JARVIS_VERSION)/$name" }
    else { $url = "https://github.com/$repo/releases/latest/download/$name" }
  }

  if (-not [Environment]::Is64BitOperatingSystem) {
    Write-Host 'error: Jarvis needs 64-bit Windows.' -ForegroundColor Red
    exit 1
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('jarvis-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $setup = Join-Path $tmp $name

  try {
    Write-Host 'Jarvis installer'
    Write-Host "-> downloading $url"
    $status = 0
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($curl) {
      # -f turns a 404 into exit 22; -w writes the HTTP status, so the two are told apart below.
      $code = & $curl.Source -fsSL -w '%{http_code}' $url -o $setup
      $status = if ("$code" -match '^[0-9]+$') { [int]"$code" } else { 0 }
      if ($LASTEXITCODE -ne 0 -and $status -lt 400) { $status = 0 }
    } else {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      try {
        Invoke-WebRequest -Uri $url -OutFile $setup -UseBasicParsing | Out-Null
      } catch [System.Net.WebException] {
        if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
        else { throw }
      }
    }
    # No release to download (this repo, before its first one): not an error to be stuck on, an answer to give.
    if ($status -eq 404 -and $env:JARVIS_SOURCE -ne '0') { Show-Source; exit 0 }
    if ($status -eq 404) { throw "no published release at $url yet." }
    if (-not (Test-Path $setup) -or (Get-Item $setup).Length -lt 1MB) { throw "download failed: $url" }

    # Close a running copy so the installer can replace it (roamies: its program name before the rename).
    $dirs = @((Join-Path $env:LOCALAPPDATA 'Jarvis'), (Join-Path $env:ProgramFiles 'Jarvis'))
    Get-Process -Name jarvis, roamies -ErrorAction SilentlyContinue | Where-Object {
      $p = $_.Path; $p -and ($dirs | Where-Object { $p.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) })
    } | Stop-Process -Force -ErrorAction SilentlyContinue

    Write-Host '-> installing'
    $proc = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
    if ($proc.ExitCode -ne 0) { throw "the installer failed (exit code $($proc.ExitCode))" }

    $app = $dirs | ForEach-Object { Join-Path $_ 'jarvis.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $app) { throw 'the installer finished, but Jarvis is not where it should be' }
    # The programs an install from before the rename left beside it (roamies.exe and its helpers): unused now.
    Get-ChildItem (Split-Path $app) -Filter 'roamies*.exe' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

    if ($env:JARVIS_NO_OPEN -ne '1') { Start-Process -FilePath $app }
    Write-Host "Jarvis is installed in $(Split-Path $app)" -ForegroundColor Green
  } catch {
    Write-Host "error: $($_.Exception.Message)" -ForegroundColor Red
    if ($env:JARVIS_SOURCE -ne '0') { Show-Source }
    exit 1
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
}

