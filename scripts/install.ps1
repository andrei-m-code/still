# Installs or updates Still on Windows:  irm <this file> | iex
# Downloads the latest release, checks it against the release's checksums, installs it for this user and adds it to
# the Start menu. No administrator rights. $env:STILL_DIR installs somewhere else.
# Everything is inside & { }, and nothing calls exit: with iex this runs in your own window.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Windows PowerShell downloads many times slower while it draws progress
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $releases = if ($env:STILL_RELEASES) { $env:STILL_RELEASES } else { 'https://github.com/andrei-m-code/still/releases/latest/download' }
  $dir = if ($env:STILL_DIR) { $env:STILL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\Still' }
  $menu = if ($env:STILL_START_MENU) { $env:STILL_START_MENU } else { [Environment]::GetFolderPath('Programs') }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('still-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $sums = Join-Path $tmp 'SHA256SUMS'
    Invoke-WebRequest "$releases/SHA256SUMS" -OutFile $sums -UseBasicParsing
    $line = Get-Content $sums | Where-Object { $_ -match '^[0-9a-f]{64}  Still-[0-9.]+-windows-x64\.zip$' } | Select-Object -First 1
    if (-not $line) { throw 'The latest release has no Windows app.' }
    $hash, $name = $line -split '  '
    Write-Host 'Installing Still, a desktop app for Claude Code, Codex and Antigravity.'
    Write-Host "Downloading $name"
    $zip = Join-Path $tmp $name
    Invoke-WebRequest "$releases/$name" -OutFile $zip -UseBasicParsing
    if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $hash) { throw "The download doesn't match its checksum." }
    Expand-Archive $zip -DestinationPath (Join-Path $tmp 'new')

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    foreach ($file in Get-ChildItem (Join-Path $tmp 'new') -File) {
      $to = Join-Path $dir $file.Name
      Remove-Item "$to.*.old" -Force -ErrorAction SilentlyContinue
      # A program that is running can't be written over, only moved aside. A session's worker carries on from there.
      if (Test-Path $to) {
        try { Remove-Item $to -Force } catch { Move-Item $to "$to.$([DateTime]::Now.Ticks).old" }
      }
      Move-Item $file.FullName $to
    }

    $app = Join-Path $dir 'Still.exe'
    New-Item -ItemType Directory -Force -Path $menu | Out-Null
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $menu 'Still.lnk'))
    $link.TargetPath = $app
    $link.WorkingDirectory = $dir
    $link.Save()

    Write-Host "Installed $app, and added Still to the Start menu."
    Write-Host 'It runs the agents you already have: install Claude Code, Codex or Antigravity for agent sessions.'
    Write-Host "To remove it, delete $dir, the Start menu entry and $(Join-Path $env:LOCALAPPDATA 'Still')."
    if (Get-Process Still -ErrorAction SilentlyContinue) {
      Write-Host 'Still is running. Close and reopen it for the new version; your sessions come back.'
    } elseif (-not $env:STILL_NO_OPEN) {
      Start-Process $app
    }
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
