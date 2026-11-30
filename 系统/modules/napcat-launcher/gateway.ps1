param([ValidateSet('status','start')][string]$Action='status')

$ErrorActionPreference='Stop'
if (!$env:FISHPET_NAPCAT_DIR){throw 'Set FISHPET_NAPCAT_DIR to the directory containing napcat.bat'}
Set-Location -LiteralPath $env:FISHPET_NAPCAT_DIR
foreach($f in 'napcat.bat','node.exe','index.js'){
  if(-not (Test-Path -LiteralPath $f -PathType Leaf)){throw 'NapCat installation incomplete'}
}
$exe=(Resolve-Path -LiteralPath 'node.exe').Path
function Running { return [bool](Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Select-Object -First 1) }

if ($Action -eq 'status'){if(Running){'running'}else{'stopped'};return}

$mutex=[Threading.Mutex]::new($false,'Local\AurabotNapCatStart')
$locked=$false
try {
  try {$locked=$mutex.WaitOne(6000)} catch [Threading.AbandonedMutexException] {$locked=$true}
  if(!$locked){'starting';return}
  if(Running){'running';return}
  $cmd=Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList '/d /c napcat.bat' -WorkingDirectory (Get-Location).Path -WindowStyle Normal -PassThru
  for($n=0;$n -lt 24;$n++){
    if(Running){'running';return}
    if($cmd.HasExited){throw 'NapCat exited before startup'}
    Start-Sleep -Milliseconds 200
  }
  'starting'
} finally {if($locked){$mutex.ReleaseMutex()};$mutex.Dispose()}
