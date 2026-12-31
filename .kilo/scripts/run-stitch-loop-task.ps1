[CmdletBinding()]
param(
  [int]$PollSeconds = 20,
  [int]$MaxWaitMinutes = 180,
  [switch]$NoWait
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir '..\..')).Path
$KiloDir = Join-Path $RepoRoot '.kilo'
$LogsDir = Join-Path $KiloDir 'logs'
$QueueHelper = Join-Path $ScriptDir 'update-stitch-task-list.mjs'
$PromptFile = Join-Path $KiloDir 'prompts\stitch-loop-auto-task.md'
$WaiterLockFile = Join-Path $KiloDir 'stitch-waiter.lock'
$SchedulerLog = Join-Path $LogsDir 'scheduler.log'

New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

function Write-SchedulerLog {
  param([string]$Message)
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  $line = "[$stamp] [pid=$PID] $Message"
  Add-Content -Path $SchedulerLog -Value $line -Encoding UTF8
  Write-Output $line
}

function Resolve-KiloExe {
  if ($env:KILO_EXE -and (Test-Path $env:KILO_EXE)) {
    return $env:KILO_EXE
  }
  $cmd = Get-Command kilo -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
  }
  $extPattern = Join-Path $env:USERPROFILE '.vscode\extensions\kilocode.kilo-code-*\bin\kilo.exe'
  $candidates = Get-ChildItem -Path $extPattern -ErrorAction SilentlyContinue | Sort-Object FullName -Descending
  if ($candidates -and $candidates.Count -gt 0) {
    return $candidates[0].FullName
  }
  throw 'kilo.exe not found. Install Kilo Code or set KILO_EXE.'
}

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

function Acquire-WaiterLock {
  if (Test-Path $WaiterLockFile) {
    try {
      $existing = Get-Content -Path $WaiterLockFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($existing -and $existing.pid -and (Test-ProcessAlive -ProcessId ([int]$existing.pid))) {
        return $false
      }
    } catch {
      # Stale or unreadable lock file; overwrite below.
    }
  }
  $payload = @{
    pid = $PID
    startedAt = (Get-Date).ToString('o')
  } | ConvertTo-Json
  Set-Content -Path $WaiterLockFile -Value $payload -Encoding UTF8
  return $true
}

function Release-WaiterLock {
  if (Test-Path $WaiterLockFile) {
    try {
      $existing = Get-Content -Path $WaiterLockFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($existing -and [int]$existing.pid -eq $PID) {
        Remove-Item -Path $WaiterLockFile -Force -ErrorAction SilentlyContinue
      }
    } catch {
      Remove-Item -Path $WaiterLockFile -Force -ErrorAction SilentlyContinue
    }
  }
}

if (-not (Acquire-WaiterLock)) {
  Write-SchedulerLog 'Another scheduled runner instance is already active or waiting. Exiting cleanly.'
  exit 0
}

try {
  Set-Location $RepoRoot
  node $QueueHelper init | Out-Null

  # If a previous runner crashed leaving a task in_progress with a dead PID, mark it failed.
  node $QueueHelper reconcile-stale | Out-Null

  $deadline = (Get-Date).AddMinutes($MaxWaitMinutes)
  while ($true) {
    $statusJson = node $QueueHelper status --json | Out-String
    $status = $statusJson | ConvertFrom-Json

    if ($status.canStart) {
      break
    }

    $prev = $status.previousTask
    Write-SchedulerLog "Previous task #$($prev.taskNumber) ($($prev.title)) is still '$($prev.status)'. Waiting..."

    if ($NoWait) {
      Write-SchedulerLog 'NoWait specified; exiting while previous task is incomplete.'
      exit 0
    }

    if ((Get-Date) -ge $deadline) {
      Write-SchedulerLog "Timed out after $MaxWaitMinutes minutes waiting for previous task #$($prev.taskNumber) to complete."
      exit 1
    }

    Start-Sleep -Seconds $PollSeconds
    node $QueueHelper reconcile-stale | Out-Null
  }

  $dirty = git status --porcelain
  if ($dirty) {
    Write-SchedulerLog "Working tree is not clean. Skipping this cycle so local edits are not mixed:`n$dirty"
    exit 0
  }

  if (-not (Test-Path $PromptFile)) {
    throw "Prompt file missing: $PromptFile"
  }

  $kiloExe = Resolve-KiloExe
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $sessionTitle = "Stitch Loop Auto-Fix $stamp"
  $sessionLog = Join-Path $LogsDir "session-$stamp.log"
  $promptText = Get-Content -Path $PromptFile -Raw -Encoding UTF8

  $env:KILO_RUNNER_PID = "$PID"
  $env:KILO_SESSION_TITLE = $sessionTitle

  Write-SchedulerLog "Starting new Kilo Code session (agent=goat, title='$sessionTitle')..."
  $headBefore = (git rev-parse HEAD).Trim()

  $previousErrorAction = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $kiloExe run $promptText --dir $RepoRoot --agent goat --auto --title $sessionTitle *> $sessionLog
  $kiloExit = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorAction

  $headAfter = (git rev-parse HEAD).Trim()
  $postStatus = (node $QueueHelper status --json | Out-String) | ConvertFrom-Json

  if ($postStatus.inProgressCount -gt 0) {
    if ($kiloExit -eq 0 -and $headAfter -ne $headBefore) {
      $shortSha = (git rev-parse --short HEAD).Trim()
      node $QueueHelper complete --commit-sha $shortSha --notes "Finalized by runner after session exit" | Out-Null
      Write-SchedulerLog "Marked task complete with local commit $shortSha."
    } else {
      node $QueueHelper fail --error "kilo run exited with code $kiloExit; see $sessionLog" | Out-Null
      Write-SchedulerLog "Marked incomplete task failed (kiloExit=$kiloExit). See $sessionLog"
    }
  } else {
    Write-SchedulerLog "Kilo session finished (exit=$kiloExit, headBefore=$headBefore, headAfter=$headAfter). Log: $sessionLog"
  }

  exit $kiloExit
} finally {
  Release-WaiterLock
}
