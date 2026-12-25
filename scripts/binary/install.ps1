# Installs the standalone `tspec.exe` (no Node.js needed) on Windows from a
# checked-out release-tag installer while formal installer assets are pending.
#
# $env:TSPEC_VERSION      exact stable release to install, e.g. 0.1.0 or v0.1.0 (default: latest stable)
# $env:TSPEC_INSTALL_DIR  where to put it (default: %LOCALAPPDATA%\Programs\tspec)
# $env:TSPEC_INSTALL_NAME file name to install as (default: tspec.exe)
# $env:TSPEC_RELEASES_URL releases page to install from (default: this project's GitHub Releases; loopback for tests)
# $env:TSPEC_DOWNLOAD_URL one folder holding the release files (mirrors, testing)
#
# Runs in Windows PowerShell 5.1 and PowerShell 7. It throws instead of
# calling exit, which would close the window of anyone who piped it into iex.
& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell 5.1 may default to TLS 1.0, which GitHub refuses, and
  # draws a progress bar that slows downloads many times over.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'

  # The OS architecture, not this PowerShell's: an x64 shell on an ARM PC
  # should still get the native ARM build. In Windows PowerShell 5.1 the bare
  # RuntimeInformation type can bind to a copy whose OSArchitecture is empty
  # (#2220), so ask for mscorlib's, and fall back to the machine-wide
  # PROCESSOR_ARCHITECTURE, which names the OS's CPU even under emulation.
  $osArch = try { [System.Runtime.InteropServices.RuntimeInformation, mscorlib]::OSArchitecture } catch { $null }
  if (-not $osArch) { $osArch = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine') }
  $arch = switch ("$osArch") {
    { $_ -in 'X64', 'AMD64' } { 'x64' }
    'Arm64' { 'arm64' }
    default { throw "tspec install: unsupported CPU $_ for Torcho Spec standalone releases" }
  }
  $asset = "tspec-windows-$arch.exe"

  $version = if ($env:TSPEC_VERSION) { $env:TSPEC_VERSION } else { 'latest' }
  if ($version -ne 'latest') {
    if (-not $version.StartsWith('v')) { $version = "v$version" }
    if ($version -notmatch '^v\d+\.\d+\.\d+$') {
      throw "tspec install: not a formal release version: $version; use a stable version like 0.1.0, or leave it out for the latest stable release"
    }
  }
  # The binary and SHA256SUMS come from the same place, so a remote plain HTTP
  # source could swap both: only https, or http to this machine. [Uri] parses
  # the host, so http://localhost:80@evil.example/ is evil.example, not loopback.
  function Assert-Source($label, $value) {
    $uri = $null
    if (-not [Uri]::TryCreate($value, 'Absolute', [ref]$uri) -or $uri.UserInfo -or
        -not ($uri.Scheme -eq 'https' -or ($uri.Scheme -eq 'http' -and $uri.IsLoopback))) {
      throw "tspec install: $label must use https (or http to localhost): $value"
    }
  }
  $officialReleases = 'https://github.com/gongshangzheng/torcho-spec/releases'
  $releases = if ($env:TSPEC_RELEASES_URL) { $env:TSPEC_RELEASES_URL.TrimEnd('/') } else { $officialReleases }
  Assert-Source 'TSPEC_RELEASES_URL' $releases
  $releasesUri = [Uri]$releases
  $releasesLoopback = $releasesUri.IsLoopback -or $releasesUri.Host -in 'localhost', '127.0.0.1', '::1', '[::1]'
  if (-not $releasesLoopback -and ($releasesUri.Scheme -ne 'https' -or $releasesUri.Host -ne 'github.com' -or
      $releasesUri.AbsolutePath.TrimEnd('/') -ne '/gongshangzheng/torcho-spec/releases')) {
    throw "tspec install: TSPEC_RELEASES_URL must point to $officialReleases (or localhost for tests): $releases"
  }
  if ($env:TSPEC_DOWNLOAD_URL) {
    Assert-Source 'TSPEC_DOWNLOAD_URL' $env:TSPEC_DOWNLOAD_URL
    $downloadUri = [Uri]$env:TSPEC_DOWNLOAD_URL
    if ($downloadUri.Scheme -ne 'http' -or -not $downloadUri.IsLoopback) {
      throw "tspec install: TSPEC_DOWNLOAD_URL must use http to localhost: $($env:TSPEC_DOWNLOAD_URL)"
    }
  }
  if ($env:TSPEC_DOWNLOAD_URL -and $version -eq 'latest') {
    throw "tspec install: loopback fixtures must set TSPEC_VERSION to an exact formal release"
  }
  $dir = if ($env:TSPEC_INSTALL_DIR) { $env:TSPEC_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\tspec' }
  # Absolute, so the user PATH entry works from any directory.
  $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir)
  $name = if ($env:TSPEC_INSTALL_NAME) { $env:TSPEC_INSTALL_NAME } else { 'tspec.exe' }

  # Staged inside the install dir so the final move is a same-volume rename.
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  # Copies set aside by an earlier upgrade, once nothing runs them any more.
  Get-ChildItem -Path $dir -Filter "$name.old-*" -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue
  $tmp = Join-Path $dir ('.tspec-install-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $exe = Join-Path $tmp $asset
    $sums = Join-Path $tmp 'SHA256SUMS'
    if ($env:TSPEC_DOWNLOAD_URL) {
      $base = $env:TSPEC_DOWNLOAD_URL.TrimEnd('/')
    } elseif ($version -ne 'latest') {
      $base = "$releases/download/$version"
    } else {
      # Stable tags from this project's release feed, newest first. Pre-release
      # and scoped tags do not match, and an incomplete newest release is not
      # replaced by an older one.
      $feed = ''
      try { $feed = (Invoke-WebRequest -UseBasicParsing -Uri "$releases.atom").Content } catch { Write-Verbose "No release feed: $_" }
      $tags = @([regex]::Matches($feed, '/releases/tag/(v\d+\.\d+\.\d+)"') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
      if ($tags.Count -eq 0) { throw "tspec install: found no stable release at $releases; refusing to install" }
      $version = $tags[0]
      $base = "$releases/download/$version"
    }

    try {
      if (-not (Test-Path $sums)) { Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile $sums }
    } catch {
      throw "tspec install: release $($version.TrimStart('v')) is missing from $releases or has no standalone files"
    }

    $lines = Get-Content $sums
    $file = $asset -replace '\.exe$', '.zip'
    $line = $lines | Where-Object { ($_ -split '\s+')[1] -eq $file } | Select-Object -First 1
    if (-not $line) { throw "tspec install: $file is not listed in SHA256SUMS for $($version.TrimStart('v'))" }
    $expected = ($line -split '\s+')[0]

    foreach ($metadataName in 'release-manifest.json', 'release-summary.json') {
      $path = Join-Path $tmp $metadataName
      try { Invoke-WebRequest -UseBasicParsing -Uri "$base/$metadataName" -OutFile $path } catch {
        throw "tspec install: $metadataName is missing for $($version.TrimStart('v'))"
      }
    }
    $manifest = Get-Content (Join-Path $tmp 'release-manifest.json') -Raw | ConvertFrom-Json
    $summary = Get-Content (Join-Path $tmp 'release-summary.json') -Raw | ConvertFrom-Json
    $manifestHash = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp 'release-manifest.json')).Hash.ToLowerInvariant()
    if ($manifest.schemaVersion -ne 1) { throw 'tspec install: unsupported release manifest schemaVersion' }
    if ($manifest.release.project -ne 'torcho-spec') { throw 'tspec install: release manifest is not for torcho-spec' }
    if ($manifest.release.productName -ne 'Torcho Spec') { throw 'tspec install: release manifest productName is not Torcho Spec' }
    if ($manifest.release.command -ne 'tspec') { throw 'tspec install: release manifest command is not tspec' }
    if ($manifest.release.version -ne $version.TrimStart('v')) { throw "tspec install: release manifest version does not match $($version.TrimStart('v'))" }
    if (-not $manifest.release.nodeRequirement) { throw 'tspec install: release manifest nodeRequirement is missing' }
    if ($manifest.graph.entry -ne 'graph/org-task-graph.mjs') { throw 'tspec install: release manifest graph entry is wrong' }
    if ($manifest.graph.interfaceEntry -ne 'graph/interface.json') { throw 'tspec install: release manifest graph interfaceEntry is wrong' }
    if (-not $manifest.graph.interfaceVersion) { throw 'tspec install: release manifest graph interfaceVersion is missing' }
    if ("$($manifest.graph.formatVersion)" -notmatch '^\d+$' -or [int]$manifest.graph.formatVersion -lt 1) { throw 'tspec install: release manifest graph formatVersion is missing or invalid' }
    if ($summary.schemaVersion -ne 1) { throw 'tspec install: unsupported release summary schemaVersion' }
    if ($summary.release.project -ne 'torcho-spec') { throw 'tspec install: release summary is not for torcho-spec' }
    if ($summary.release.version -ne $version.TrimStart('v')) { throw "tspec install: release summary version does not match $($version.TrimStart('v'))" }
    if ($summary.release.manifestSha256 -ne $manifestHash) { throw 'tspec install: release manifest digest mismatch' }

    $duplicate = @($manifest.targets | Group-Object asset | Where-Object Count -gt 1 | Select-Object -First 1)
    if ($duplicate) { throw "tspec install: release manifest has duplicate target records: $($duplicate.Name)" }
    $duplicate = @($manifest.targets | Group-Object { "$($_.platform)-$($_.architecture)-$($_.libc)" } | Where-Object Count -gt 1 | Select-Object -First 1)
    if ($duplicate) { throw "tspec install: release manifest has duplicate target records: $($duplicate.Name)" }
    $targetAsset = $asset.Replace('.exe', '')
    $targets = @($manifest.targets | Where-Object { $_.asset -eq $targetAsset })
    if ($targets.Count -ne 1) { throw "tspec install: release manifest has $($targets.Count) records for $targetAsset; expected exactly one" }
    $target = $targets[0]
    $summaryTargets = @($summary.targets | Where-Object { $_.asset -eq $targetAsset })
    if ($summaryTargets.Count -ne 1) { throw "tspec install: release summary has $($summaryTargets.Count) records for $targetAsset; expected exactly one" }
    $summaryDuplicate = @($summary.targets | Group-Object asset | Where-Object Count -gt 1 | Select-Object -First 1)
    if ($summaryDuplicate) { throw "tspec install: release summary has duplicate target records: $($summaryDuplicate.Name)" }
    $summaryTarget = $summaryTargets[0]
    if ($target.archive -ne $file -or $target.packageSha256 -ne $expected) { throw "tspec install: release manifest digest for $file does not match SHA256SUMS" }
    if ($summaryTarget.archive -ne $file -or $summaryTarget.packageSha256 -ne $expected) { throw "tspec install: release summary digest for $file does not match SHA256SUMS" }
    if ($target.platform -ne 'windows' -or $target.architecture -ne $arch) { throw "tspec install: release target $($target.asset) does not match this machine" }
    if ($target.libc) { throw "tspec install: release target $($target.asset) declares libc on windows" }
    if ($target.cliEntry -ne 'tspec.exe') { throw "tspec install: release target $($target.asset) cliEntry is $($target.cliEntry), expected tspec.exe" }
    if ($target.releaseVersion -ne $manifest.release.version) { throw "tspec install: release target $($target.asset) releaseVersion does not match manifest" }
    if ($target.nodeRequirement -ne $manifest.release.nodeRequirement) { throw "tspec install: release target $($target.asset) nodeRequirement does not match manifest" }
    if ($target.graphModule -ne $manifest.graph.entry) { throw "tspec install: release target $($target.asset) graphModule does not match manifest" }
    if ($target.graphInterface -ne $manifest.graph.interfaceEntry) { throw "tspec install: release target $($target.asset) graphInterface does not match manifest" }
    if ($target.interfaceVersion -ne $manifest.graph.interfaceVersion) { throw "tspec install: release target $($target.asset) interfaceVersion does not match manifest" }
    if ($target.formatVersion -ne $manifest.graph.formatVersion) { throw "tspec install: release target $($target.asset) formatVersion does not match manifest" }

    Write-Host "Downloading $file ($($version.TrimStart('v')))..."
    $download = Join-Path $tmp $file
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $download
    } catch {
      throw "tspec install: could not download $base/$file; release $($version.TrimStart('v')) has no $file"
    }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $download).Hash
    if ($actual -ne $expected) { throw "tspec install: checksum mismatch for $file; refusing to install" }
    $unpacked = Join-Path $tmp 'unpacked'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($download)
    try {
      $memberNames = @()
      foreach ($entry in $zip.Entries) {
        $entryName = $entry.FullName
        $memberNames += $entryName
        if ($entryName.StartsWith('/') -or $entryName.Contains('\') -or
            $entryName.Split('/') -contains '..') {
          throw "tspec install: archive member escapes the release root: $entryName"
        }
        if (-not ($entryName -eq 'tspec.exe' -or $entryName -eq 'LICENSE' -or
            $entryName -eq 'graph/' -or $entryName -match '^graph/.+$' -or
            $entryName -eq 'schemas/' -or $entryName -match '^schemas/.+$')) {
          throw "tspec install: archive member is not part of the release package: $entryName"
        }
        $mode = ($entry.ExternalAttributes -shr 16) -band 0xF000
        if ($mode -eq 0xA000) { throw "tspec install: archive contains a symbolic link, which is not allowed: $entryName" }
      }
      foreach ($required in 'tspec.exe', 'LICENSE', 'graph/org-task-graph.mjs', 'graph/interface.json') {
        if ($memberNames -notcontains $required) { throw "tspec install: archive is missing required file $required" }
      }
      $graphEntries = @($memberNames | Where-Object { $_ -eq 'graph/' -or $_ -eq 'schemas/' -or $_ -match '^graph/.+$' -or $_ -match '^schemas/.+$' })
      if ($graphEntries.Count -eq 0) { throw 'tspec install: archive is missing graph or schema resources' }
      $interfaceEntry = $zip.GetEntry('graph/interface.json')
      $interfaceReader = New-Object IO.StreamReader($interfaceEntry.Open())
      try { $graphInterface = $interfaceReader.ReadToEnd() | ConvertFrom-Json } finally { $interfaceReader.Dispose() }
      if ($graphInterface.schemaVersion -ne 1) { throw "tspec install: release graph interface has unsupported schemaVersion $($graphInterface.schemaVersion)" }
      if ($graphInterface.entry -ne 'graph/org-task-graph.mjs') { throw "tspec install: release graph interface entry is $($graphInterface.entry), expected graph/org-task-graph.mjs" }
      if ($graphInterface.interfaceVersion -ne $manifest.graph.interfaceVersion) { throw "tspec install: release graph interface interfaceVersion is $($graphInterface.interfaceVersion), expected $($manifest.graph.interfaceVersion)" }
      if ($graphInterface.formatVersion -ne $manifest.graph.formatVersion) { throw "tspec install: release graph interface formatVersion is $($graphInterface.formatVersion), expected $($manifest.graph.formatVersion)" }
      if ($graphInterface.releaseVersion -ne $manifest.release.version) { throw "tspec install: release graph interface releaseVersion is $($graphInterface.releaseVersion), expected $($manifest.release.version)" }
      if ($graphInterface.nodeRequirement -ne $manifest.release.nodeRequirement) { throw "tspec install: release graph interface nodeRequirement is $($graphInterface.nodeRequirement), expected $($manifest.release.nodeRequirement)" }
    } finally {
      $zip.Dispose()
    }
    Expand-Archive -Path $download -DestinationPath $unpacked
    $entries = Get-ChildItem -Path $unpacked -Force -Recurse
    foreach ($entry in $entries) {
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "tspec install: archive contains a link, which is not allowed: $($entry.FullName)" }
      if ($entry.FullName -notlike "$unpacked\*") { throw "tspec install: archive member escapes the release root: $($entry.FullName)" }
    }
    Move-Item -Path (Join-Path $unpacked 'tspec.exe') -Destination $exe

    $installed = $null
    # A binary that cannot start at all throws instead of setting an exit code.
    try { $installed = & $exe --version } catch { Write-Verbose "tspec --version failed: $_" }
    if ($LASTEXITCODE -ne 0 -or -not $installed) {
      # Antivirus that distrusts the file deletes it or stops it from starting
      # (#2243), which is not a Windows version problem and should not read as one.
      if (-not (Test-Path -LiteralPath $exe)) {
        throw "tspec install: $asset was removed before it could run, most likely by your antivirus"
      }
      throw "tspec install: the downloaded $asset does not run on this machine. It needs Windows 10 or later; on those, your antivirus may be blocking it"
    }
    if ($installed -ne $version.TrimStart('v')) {
      throw "tspec install: downloaded $asset reports version $installed, expected $($version.TrimStart('v'))"
    }

    $target = Join-Path $dir $name
    # Windows cannot overwrite a running exe, and `tspec install` runs this
    # from the very exe it replaces. Renaming a running exe is allowed, so the
    # old copy moves aside: deleted now, or by the next install if still running.
    $old = $null
    if (Test-Path $target) {
      $old = "$target.old-" + [Guid]::NewGuid().ToString('N')
      Rename-Item -Path $target -NewName (Split-Path $old -Leaf)
    }
    # Windows can keep the new exe locked for a moment after the version check
    # above ran it, usually while antivirus scans it, so the move is retried.
    for ($attempt = 1; ; $attempt++) {
      try {
        Move-Item -Path $exe -Destination $target
        break
      } catch {
        if ($attempt -lt 10) { Start-Sleep -Milliseconds 500; continue }
        if ($old) { Rename-Item -Path $old -NewName $name -ErrorAction SilentlyContinue }
        throw "tspec install: could not install to ${target}: $($_.Exception.Message)"
      }
    }
    if ($old) { Remove-Item -Force -Path $old -ErrorAction SilentlyContinue }
    # Clear any "downloaded from the internet" mark so Windows does not block it.
    Unblock-File -Path $target -ErrorAction SilentlyContinue
    Write-Host "Installed tspec $installed to $target"
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }

  # Unlike a shell profile, the user PATH is the standard place for this on
  # Windows. Only appended to, and only when missing. Read and written raw:
  # [Environment]::SetEnvironmentVariable would save it expanded, turning
  # entries like %USERPROFILE%\bin into fixed paths for good.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $entries = @($raw -split ';' | Where-Object { $_ })
    if ($entries -notcontains $dir) {
      $key.SetValue('Path', (($entries + $dir) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
      # Setting any user variable broadcasts the change, so new terminals see it.
      [Environment]::SetEnvironmentVariable('TSPEC_INSTALL_PATH_CHANGED', '1', 'User')
      [Environment]::SetEnvironmentVariable('TSPEC_INSTALL_PATH_CHANGED', $null, 'User')
      $env:Path = "$env:Path;$dir"
      Write-Host "Added $dir to your user PATH. Open a new terminal to use tspec everywhere."
    }
  } finally {
    $key.Close()
  }
}
