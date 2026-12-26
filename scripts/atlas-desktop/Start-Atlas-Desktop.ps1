param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$work = Join-Path $root '.netlify\atlas-desktop'
$sourceStore = 'F:\Ollama\models'
$sourceApp = 'F:\Ollama\app'
$pgData = Join-Path $root '.netlify\valuation-expansion-research-pg\data'
$pgControl = 'C:\Program Files\PostgreSQL\17\bin\pg_ctl.exe'
$modelPort = 11583
$databasePort = 26924
$digest = '84f7ed8042fa7cdbd902f7dcb7d0370e032095047cc3244179f263b77b5bc318'
$runtime = $null
$harness = $null
$pgStarted = $false
$exitCode = 1

function Get-PilotListeners {
    @(Get-NetTCPConnection -State Listen -LocalPort $modelPort,$databasePort,54429 -ErrorAction SilentlyContinue)
}

function Get-HostCpuLoad {
    $total = @(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'")
    if ($total.Count -ne 1 -or $null -eq $total[0].PercentProcessorTime) { throw 'The host-wide CPU counter is unavailable.' }
    return [int]$total[0].PercentProcessorTime
}

function Assert-HostHeadroom {
    $freeGiB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
    $load = Get-HostCpuLoad
    if ($freeGiB -lt 14 -or $load -gt 65) {
        throw 'Insufficient resource headroom for an isolated CPU pilot.'
    }
    Write-Output ("Host preflight: CPU {0}%, available memory {1:N2} GiB." -f $load,$freeGiB)
}

function Copy-VerifiedBlob($descriptor, $destination) {
    if ($descriptor.digest -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Invalid model layer descriptor.' }
    $name = $descriptor.digest.Replace(':','-')
    $from = Join-Path $sourceStore "blobs\$name"
    $to = Join-Path $destination $name
    if ((Get-Item -LiteralPath $from).Length -ne $descriptor.size) { throw 'Installed model layer size mismatch.' }
    Copy-Item -LiteralPath $from -Destination $to
    if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLowerInvariant() -cne $descriptor.digest.Substring(7)) {
        throw 'Local model layer digest mismatch.'
    }
}

function New-PilotProcess($executable, $arguments) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $executable
    $info.WorkingDirectory = $work
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.Environment.Clear()
    foreach ($name in @('SystemRoot','WINDIR','SystemDrive','COMSPEC','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE')) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { $info.Environment[$name] = $value }
    }
    $info.Environment['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
    $info.Environment['TEMP'] = Join-Path $work 'temp'
    $info.Environment['TMP'] = $info.Environment['TEMP']
    $info.Environment['USERPROFILE'] = Join-Path $work 'home'
    $info.Environment['HOME'] = $info.Environment['USERPROFILE']
    $info.Environment['APPDATA'] = $info.Environment['USERPROFILE']
    $info.Environment['LOCALAPPDATA'] = $info.Environment['USERPROFILE']
    foreach ($arg in $arguments) { $info.ArgumentList.Add($arg) }
    return $info
}

function Stop-PilotProcess($process) {
    if ($null -ne $process -and -not $process.HasExited) {
        $process.Kill($true)
        if (-not $process.WaitForExit(5000)) { throw "Pilot process $($process.Id) did not exit." }
    }
}

try {
    if (@(Get-PilotListeners).Count -ne 0) { throw 'An isolated pilot port is already occupied.' }
    if (Test-Path -LiteralPath (Join-Path $pgData 'postmaster.pid')) { throw 'The disposable database may already be running.' }
    if ((Get-Content -LiteralPath (Join-Path $pgData 'PG_VERSION') -Raw).Trim() -ne '17') { throw 'Disposable database identity mismatch.' }
    if (!(Test-Path -LiteralPath (Join-Path $root 'node_modules/vite'))) { throw 'Atlas dependencies must already be installed.' }
    Assert-HostHeadroom

    $store = Join-Path $work 'models'
    $blobs = Join-Path $store 'blobs'
    $manifests = Join-Path $store 'manifests\registry.ollama.ai\library\qwen3-vl'
    $app = Join-Path $work 'app'
    $cpuLibraries = Join-Path $app 'lib\ollama'
    $sourceManifest = Join-Path $sourceStore 'manifests\registry.ollama.ai\library\qwen3-vl\4b-instruct'
    $manifest = Get-Content -LiteralPath $sourceManifest -Raw | ConvertFrom-Json
    $inner = @($manifest.layers | Where-Object digest -ceq "sha256:$digest")
    if ($inner.Count -ne 1) { throw 'The installed manifest does not reference the approved model digest.' }
    if (!(Test-Path -LiteralPath (Join-Path $work 'runtime-staged'))) {
    foreach ($directory in @($blobs,$manifests,$cpuLibraries,(Join-Path $work 'temp'),(Join-Path $work 'home'))) {
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
    }
    foreach ($descriptor in @($manifest.config) + @($manifest.layers)) {
        Copy-VerifiedBlob $descriptor $blobs
    }
    Copy-Item -LiteralPath $sourceManifest -Destination (Join-Path $manifests '4b-instruct')
    Copy-Item -LiteralPath (Join-Path $sourceApp 'ollama.exe') -Destination $app
    Get-ChildItem -LiteralPath (Join-Path $sourceApp 'lib\ollama') -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $cpuLibraries
    }
        New-Item -ItemType File -Path (Join-Path $work 'runtime-staged') -Force | Out-Null
    }
    $stagedManifest = Join-Path $manifests '4b-instruct'
    $approvedManifest = Join-Path $blobs "sha256-$digest"
    if ((Get-FileHash -LiteralPath $approvedManifest).Hash.ToLowerInvariant() -cne $digest) {
        throw 'Staged approved model manifest digest changed.'
    }
    $currentDigest = (Get-FileHash -LiteralPath $stagedManifest).Hash.ToLowerInvariant()
    if ($currentDigest -cne $digest) {
        if ($currentDigest -cne (Get-FileHash -LiteralPath $sourceManifest).Hash.ToLowerInvariant()) {
            throw 'Staged manifest changed since verification.'
        }
        Copy-Item -LiteralPath $approvedManifest -Destination $stagedManifest
    }
    if ((Get-FileHash -LiteralPath $stagedManifest).Hash.ToLowerInvariant() -cne $digest) {
        throw 'Isolated model manifest does not match the approved digest.'
    }
    if ((Get-FileHash -LiteralPath (Join-Path $app 'ollama.exe')).Hash -ne (Get-FileHash -LiteralPath (Join-Path $sourceApp 'ollama.exe')).Hash) {
        throw 'Staged runtime changed since verification.'
    }
    Assert-HostHeadroom
    if (@(Get-PilotListeners).Count -ne 0) { throw 'A pilot port became occupied during staging.' }
    $pgLog = Join-Path $work 'postgres.log'
    & $pgControl start -D $pgData -l $pgLog -o '-p 26924 -h 127.0.0.1' -w -t 10
    $pgStarted = $LASTEXITCODE -eq 0
    if (-not $pgStarted) {
        # A startup timeout can still leave our own exact cluster running.
        $pidFile = Join-Path $pgData 'postmaster.pid'
        $pgStarted = Test-Path -LiteralPath $pidFile
        throw 'Disposable database failed to start.'
    }
    $pgPid = [int](Get-Content -LiteralPath (Join-Path $pgData 'postmaster.pid') -TotalCount 1)
    $pgListeners = @(Get-PilotListeners | Where-Object LocalPort -eq $databasePort)
    if ($pgListeners.Count -ne 1 -or $pgListeners[0].LocalAddress -ne '127.0.0.1' -or $pgListeners[0].OwningProcess -ne $pgPid) {
        throw 'Disposable database listener identity mismatch.'
    }

    $info = New-PilotProcess (Join-Path $app 'ollama.exe') @('serve')
    $info.Environment['OLLAMA_HOST'] = "127.0.0.1:${modelPort}"
    $info.Environment['OLLAMA_MODELS'] = $store
    $info.Environment['OLLAMA_NO_CLOUD'] = '1'
    $info.Environment['OLLAMA_VULKAN'] = '0'
    $info.Environment['OLLAMA_LLM_LIBRARY'] = 'cpu'
    $info.Environment['CUDA_VISIBLE_DEVICES'] = '-1'
    $info.Environment['HIP_VISIBLE_DEVICES'] = '-1'
    $info.Environment['ROCR_VISIBLE_DEVICES'] = '-1'
    $info.Environment['GGML_VK_VISIBLE_DEVICES'] = '-1'
    $info.Environment['OMP_NUM_THREADS'] = '4'
    $info.Environment['OLLAMA_NUM_PARALLEL'] = '1'
    $info.Environment['OLLAMA_MAX_LOADED_MODELS'] = '1'
    $info.Environment['OLLAMA_KEEP_ALIVE'] = '120s'
    $runtime = [Diagnostics.Process]::Start($info)
    $runtimeOut = $runtime.StandardOutput.ReadToEndAsync()
    $runtimeErr = $runtime.StandardError.ReadToEndAsync()
    $runtime.ProcessorAffinity = [IntPtr]15
    $runtime.PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal
    $runtime.Refresh()
    if ($runtime.ProcessorAffinity.ToInt64() -ne 15) { throw 'The dedicated runtime CPU affinity could not be verified.' }

    $tags = $null
    $modelUrl = "http://127.0.0.1:${modelPort}"
    for ($index=0; $index -lt 20; $index++) {
        if ($runtime.HasExited) { throw 'The isolated model runtime exited before startup.' }
        try { $tags = Invoke-RestMethod -Uri "$modelUrl/api/tags" -TimeoutSec 1; break }
        catch { Start-Sleep -Milliseconds 500 }
    }
    $modelListeners = @(Get-PilotListeners | Where-Object LocalPort -eq $modelPort)
    if ($modelListeners.Count -ne 1 -or $modelListeners[0].LocalAddress -ne '127.0.0.1' -or $modelListeners[0].OwningProcess -ne $runtime.Id) {
        throw 'CPU runtime listener identity mismatch.'
    }
    if ($null -ne $tags) {
        $tags.models | Select-Object model,name,digest,size | ConvertTo-Json -Compress | Write-Output
    }
    if ($null -eq $tags -or @($tags.models).Count -ne 1 -or $tags.models[0].model -cne 'qwen3-vl:4b-instruct' -or $tags.models[0].digest -cne $digest) {
        throw 'The isolated runtime model identity did not match the approval.'
    }
    Write-Output "Verified isolated loopback listener and approved Qwen digest. GPU libraries are absent from the pilot runtime."

    $node = New-PilotProcess 'C:\Program Files\nodejs\node.exe' @((Join-Path $root 'scripts\atlas-desktop\server.mjs'))
    $node.RedirectStandardOutput = $false
    $node.RedirectStandardError = $false
    $harness = [Diagnostics.Process]::Start($node)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($harness.HasExited -or $watch.Elapsed.TotalSeconds -gt 60) { throw 'Atlas desktop failed to start.' }
        try { $ready = Invoke-WebRequest -Uri 'http://localhost:54429/' -TimeoutSec 1 -ErrorAction Stop; break }
        catch { Start-Sleep -Milliseconds 500 }
    } while ($true)
    if ($ready.StatusCode -ne 200) { throw 'Atlas desktop readiness check failed.' }
    $listener = @(Get-PilotListeners | Where-Object LocalPort -eq 54429)
    if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $listener[0].OwningProcess -ne $harness.Id) {
        throw 'Atlas desktop listener identity mismatch.'
    }
    if (-not $NoBrowser) { Start-Process -FilePath 'http://localhost:54429/' -WindowStyle Normal }
    Write-Output 'Open http://localhost:54429/ and sign in with your existing Atlas Owner account. Close with Ctrl+C.'
    $busy = 0
    while (-not $harness.WaitForExit(5000)) {
        if ($watch.Elapsed.TotalMinutes -gt 31) { throw 'Atlas desktop time limit reached.' }
        $load = Get-HostCpuLoad
        $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
        ('{0:o},cpu={1},freeGiB={2:N2}' -f [DateTime]::UtcNow,$load,$free) | Add-Content -LiteralPath (Join-Path $work 'desktop-resource-samples.log')
        if ($load -ge 90) { $busy++ } else { $busy = 0 }
        if ($busy -ge 3 -or $free -lt 10) {
            throw ('Atlas desktop stopped to protect concurrent workloads (CPU {0}%, available memory {1:N1} GiB).' -f $load,$free)
        }
    }
    $exitCode = $harness.ExitCode
}
finally {
    try { Stop-PilotProcess $harness } finally {
        try {
            if ($null -ne $runtime) {
                Stop-PilotProcess $runtime
                if (Test-Path -LiteralPath $work) {
                    $runtimeOut.Result | Set-Content -LiteralPath (Join-Path $work 'ollama.stdout.log')
                    $runtimeErr.Result | Set-Content -LiteralPath (Join-Path $work 'ollama.stderr.log')
                }
            }
        } finally {
            if ($pgStarted) {
                & $pgControl stop -D $pgData -m fast -w -t 10
                if ($LASTEXITCODE -ne 0) { throw 'Disposable database shutdown requires verification.' }
            }
        }
    }
    if (@(Get-PilotListeners).Count -ne 0) { throw 'A pilot listener remains active and requires verification.' }
    Write-Output 'Isolated pilot ports are closed.'
}
exit $exitCode
