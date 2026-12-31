$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir '..\..')).Path
$KiloDir = Join-Path $RepoRoot '.kilo'
$LoopControlFile = Join-Path $KiloDir 'loop-control.json'
$WaiterLockFile = Join-Path $KiloDir 'stitch-waiter.lock'
$QueueHelper = Join-Path $ScriptDir 'update-stitch-task-list.mjs'

New-Item -ItemType Directory -Force -Path $KiloDir | Out-Null

$control = @{
  active = $false
  updatedAt = (Get-Date).ToString('o')
  updatedBy = 'stop-stitch-loop'
} | ConvertTo-Json
Set-Content -Path $LoopControlFile -Value $control -Encoding UTF8

$runningPid = $null
if (Test-Path $WaiterLockFile) {
  try {
    $parsed = Get-Content -Path $WaiterLockFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($parsed -and $parsed.pid) {
      $null = Get-Process -Id ([int]$parsed.pid) -ErrorAction Stop
      $runningPid = [int]$parsed.pid
    }
  } catch {
    $runningPid = $null
  }
}

$status = (node $QueueHelper status --json | Out-String) | ConvertFrom-Json

if ($runningPid -and -not $status.canStart -and $status.previousTask) {
  Write-Output "Stop requested. Runner (PID $runningPid) will finish current task #$($status.previousTask.taskNumber) ($($status.previousTask.title)) and stop before starting a new one."
} elseif ($runningPid) {
  Write-Output "Stop requested. Runner (PID $runningPid) is shutting down before the next cycle."
} else {
  Write-Output "Stitch Loop is stopped (no active loop runner)."
}

Write-Output "To start again later: npm run stitch:loop:start"
