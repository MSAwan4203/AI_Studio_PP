$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir '..\..')).Path
$KiloDir = Join-Path $RepoRoot '.kilo'
$RunnerScript = Join-Path $ScriptDir 'run-stitch-loop-task.ps1'
$LoopControlFile = Join-Path $KiloDir 'loop-control.json'
$WaiterLockFile = Join-Path $KiloDir 'stitch-waiter.lock'
$LogsDir = Join-Path $KiloDir 'logs'

New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

function Test-ProcessAlive {
  param([int]$ProcessId)
  if ($ProcessId -le 0) { return $false }
  try {
    $null = Get-Process -Id $ProcessId -ErrorAction Stop
    return $true
  } catch {
    return $false
  }
}

$control = @{
  active = $true
  updatedAt = (Get-Date).ToString('o')
  updatedBy = 'start-stitch-loop'
} | ConvertTo-Json
Set-Content -Path $LoopControlFile -Value $control -Encoding UTF8

$existingLock = $null
if (Test-Path $WaiterLockFile) {
  try {
    $parsed = Get-Content -Path $WaiterLockFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($parsed -and $parsed.pid -and (Test-ProcessAlive -ProcessId ([int]$parsed.pid))) {
      $existingLock = $parsed
    }
  } catch {
    $existingLock = $null
  }
}

if ($existingLock -and $existingLock.mode -eq 'continuous') {
  Write-Output "Stitch Loop continuous runner is already running (PID $($existingLock.pid))."
  Write-Output "Task list: .kilo\stitch-tasks.md"
  Write-Output "To stop after the current task finishes: npm run stitch:loop:stop"
  exit 0
}

$argList = @(
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy', 'Bypass',
  '-WindowStyle', 'Hidden',
  '-File', "`"$RunnerScript`"",
  '-Continuous'
)

$proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -WorkingDirectory $RepoRoot -WindowStyle Hidden -PassThru

if ($existingLock) {
  Write-Output "Continuous Stitch Loop started in background (PID $($proc.Id))."
  Write-Output "An earlier task runner (PID $($existingLock.pid)) is currently finishing; the loop will automatically continue right after it ends."
} else {
  Write-Output "Continuous Stitch Loop started in background (PID $($proc.Id))."
}

Write-Output "Watch progress in: .kilo\stitch-tasks.md and .kilo\logs\scheduler.log"
Write-Output "To stop gracefully after the active task finishes: npm run stitch:loop:stop"
