param([ValidateSet('start','backup','restore','handoff','publish','check')][string]$Mode='start')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$env:PYTHONUTF8='1'
$sys=$PSScriptRoot
$engine=Join-Path $sys 'runtime'
$node=Join-Path $engine 'node.exe'
$hostPath=Join-Path $sys 'host'
$cache=Join-Path $sys 'npm-cache'
$env:npm_config_cache=$cache
$env:npm_config_audit='false'
$env:npm_config_fund='false'
$gate=New-Object System.Threading.Mutex($false,'Local\FishpetBootstrapV1')
$have=$false
try {
  try { $have=$gate.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $have=$true }
  if (!$have) { throw '另一个窗口正在准备依赖，请等待它完成。' }
  if (!(Test-Path -LiteralPath $node)) {
    $arch=if ($env:PROCESSOR_ARCHITEW6432){$env:PROCESSOR_ARCHITEW6432}else{$env:PROCESSOR_ARCHITECTURE}
    if ($arch -eq 'ARM64') {
      $flavour='arm64'
      $sha='a0c807319fede24c4a0d8f84564c82a619bd313b16b10c007c383c2609e99171'
    } elseif ($arch -eq 'AMD64') {
      $flavour='x64'
      $sha='d2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5'
    } else { throw '需要 64 位 Windows 10/11。' }
    $dist="node-v24.22.1-win-$flavour"
    $tmp=Join-Path $sys ('.setup-'+[Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
      $zip=Join-Path $tmp 'node.zip'
      Write-Host '首次启动正在下载固定版本 Node.js，请保持联网。'
      [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
      try {
        Invoke-WebRequest -UseBasicParsing -TimeoutSec 90 -Uri "https://nodejs.org/dist/v24.22.1/$dist.zip" -OutFile $zip
      } catch {
        Write-Host 'Node.js 官方下载失败，正在尝试备用镜像，下载后将核对相同的 SHA-256。'
        Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -Uri "https://cdn.npmmirror.com/binaries/node/v24.22.1/$dist.zip" -OutFile $zip
      }
      if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha){ throw 'Node 下载校验失败，请重新启动。' }
      Expand-Archive -LiteralPath $zip -DestinationPath $tmp
      Move-Item -LiteralPath (Join-Path $tmp $dist) -Destination $engine
    } finally {Remove-Item -LiteralPath $tmp -Recurse -Force}
  }
  $env:Path="$engine;$env:Path"
  $lock=(Get-FileHash -LiteralPath (Join-Path $hostPath 'package-lock.json') -Algorithm SHA256).Hash
  $stamp=Join-Path $hostPath '.ready'
  if ($Mode -in 'start','publish','check') {
    if (!(Test-Path -LiteralPath $stamp) -or (Get-Content -LiteralPath $stamp -Raw).Trim() -ne $lock -or !(Test-Path -LiteralPath (Join-Path $hostPath 'node_modules/@deepseek-ai/dsh/lib/bin.js'))) {
      Write-Host '正在按锁文件安装 DSH、AuraBot 和创作依赖，首次可能需要数分钟。'
      Push-Location -LiteralPath $hostPath
      try {
        & $node (Join-Path $engine 'node_modules/npm/bin/npm-cli.js') ci --ignore-scripts --include=optional --no-audit --no-fund
        if ($LASTEXITCODE -ne 0){ throw '依赖安装失败，请确认能访问 registry.npmjs.org，随后再次启动。' }
        [IO.File]::WriteAllText($stamp,$lock)
      } finally {Pop-Location}
    }
  }
  $gate.ReleaseMutex(); $have=$false
  if ($Mode -eq 'check') { & $node (Join-Path $sys 'tests/check.mjs') } else { & $node (Join-Path $sys 'launch.mjs') $Mode }
  exit $LASTEXITCODE
} catch { Write-Host $_.Exception.Message -ForegroundColor Red; exit 1 }
finally { if ($have){$gate.ReleaseMutex()};$gate.Dispose() }
