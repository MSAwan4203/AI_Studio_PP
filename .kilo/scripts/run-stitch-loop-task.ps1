[CmdletBinding()]
param(
  [switch]$Continuous,
  [int]$PollSeconds = 20,
  [int]$MaxWaitMinutes = 180,
  [int]$CooldownSeconds = 10,
  [int]$MaxConsecutiveFailures = 2,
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
$LoopControlFile = Join-Path $KiloDir 'loop-control.json'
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
  $patterns = @(
    (Join-Path $env:USERPROFILE '.antigravity-ide\extensions\kilocode.kilo-code-*\bin\kilo.exe'),
    (Join-Path $env:USERPROFILE '.vscode\extensions\kilocode.kilo-code-*\bin\kilo.exe')
  )
  $candidates = foreach ($pattern in $patterns) {
    Get-ChildItem -Path $pattern -ErrorAction SilentlyContinue
  }
  $ranked = $candidates | ForEach-Object {
    $ver = [version]'0.0.0'
    if ($_.FullName -match 'kilocode\.kilo-code-(\d+\.\d+\.\d+)') {
      $ver = [version]$Matches[1]
    }
    [pscustomobject]@{ Version = $ver; Path = $_.FullName }
  } | Sort-Object Version -Descending
  if ($ranked -and $ranked.Count -gt 0) {
    return $ranked[0].Path
  }
  $cmd = Get-Command kilo -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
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

function Read-LoopControl {
  if (-not (Test-Path $LoopControlFile)) {
    return $true
  }
  try {
    $ctrl = Get-Content -Path $LoopControlFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -ne $ctrl.active) {
      return [bool]$ctrl.active
    }
  } catch {
    return $true
  }
  return $true
}

function Set-LoopControl {
  param(
    [bool]$Active,
    [string]$Reason
  )
  $payload = @{
    active = $Active
    updatedAt = (Get-Date).ToString('o')
    updatedBy = $Reason
  } | ConvertTo-Json
  Set-Content -Path $LoopControlFile -Value $payload -Encoding UTF8
}

function Acquire-RunnerLock {
  param([string]$Mode)

  while ($true) {
    $blocking = $null
    if (Test-Path $WaiterLockFile) {
      try {
        $existing = Get-Content -Path $WaiterLockFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($existing -and $existing.pid -and (Test-ProcessAlive -ProcessId ([int]$existing.pid))) {
          $blocking = $existing
        }
      } catch {
        $blocking = $null
      }
    }

    if (-not $blocking) {
      $payload = @{
        pid = $PID
        mode = $Mode
        startedAt = (Get-Date).ToString('o')
      } | ConvertTo-Json
      Set-Content -Path $WaiterLockFile -Value $payload -Encoding UTF8
      return $true
    }

    $existingMode = if ($blocking.mode) { [string]$blocking.mode } else { 'single' }
    if ($Mode -eq 'continuous' -and $existingMode -ne 'continuous') {
      if (-not (Read-LoopControl)) {
        Write-SchedulerLog 'Loop stop requested before taking over from active single run.'
        return $false
      }
      Write-SchedulerLog "Waiting for active single run (pid=$($blocking.pid)) to finish before starting continuous loop..."
      Start-Sleep -Seconds $PollSeconds
      continue
    }

    return $false
  }
}

function Release-RunnerLock {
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

$runMode = if ($Continuous) { 'continuous' } else { 'single' }
if (-not (Acquire-RunnerLock -Mode $runMode)) {
  Write-SchedulerLog 'Another Stitch Loop runner instance is already active. Exiting cleanly.'
  exit 0
}

try {
  Set-Location $RepoRoot
  node $QueueHelper init | Out-Null

  $consecutiveFailures = 0
  $lastExitCode = 0

  while ($true) {
    if ($Continuous -and -not (Read-LoopControl)) {
      Write-SchedulerLog 'Loop stopped (loop-control.json active=false).'
      break
    }

    # If a previous runner crashed leaving a task in_progress with a dead PID, mark it failed.
    node $QueueHelper reconcile-stale | Out-Null

    $deadline = (Get-Date).AddMinutes($MaxWaitMinutes)
    $waitAborted = $false
    while ($true) {
      if ($Continuous -and -not (Read-LoopControl)) {
        Write-SchedulerLog 'Loop stop requested while waiting for previous task.'
        $waitAborted = $true
        break
      }

      $statusJson = node $QueueHelper status --json | Out-String
      $status = $statusJson | ConvertFrom-Json

      if ($status.canStart) {
        break
      }

      $prev = $status.previousTask
      Write-SchedulerLog "Previous task #$($prev.taskNumber) ($($prev.title)) is still '$($prev.status)'. Waiting..."

      if ($NoWait) {
        Write-SchedulerLog 'NoWait specified; exiting while previous task is incomplete.'
        $waitAborted = $true
        break
      }

      if ((Get-Date) -ge $deadline) {
        Write-SchedulerLog "Timed out after $MaxWaitMinutes minutes waiting for previous task #$($prev.taskNumber) to complete."
        $lastExitCode = 1
        $waitAborted = $true
        break
      }

      Start-Sleep -Seconds $PollSeconds
      node $QueueHelper reconcile-stale | Out-Null
    }

    if ($waitAborted) {
      break
    }

    $dirty = git status --porcelain
    if ($dirty) {
      Write-SchedulerLog "Working tree is not clean. Stopping before starting a new task so local edits are not mixed:`n$dirty"
      if ($Continuous) {
        Set-LoopControl -Active $false -Reason 'dirty-working-tree'
      }
      break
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

    Write-SchedulerLog "Starting new Kilo Code session (exe='$kiloExe', agent=goat, title='$sessionTitle')..."
    $preStatus = (node $QueueHelper status --json | Out-String) | ConvertFrom-Json
    $headBefore = (git rev-parse HEAD).Trim()

    $previousErrorAction = $ErrorActionPreference
    $previousOutputEncoding = $OutputEncoding
    $ErrorActionPreference = 'Continue'
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $promptText | & $kiloExe run --dir $RepoRoot --agent goat --auto --title $sessionTitle *> $sessionLog
    $kiloExit = $LASTEXITCODE
    $OutputEncoding = $previousOutputEncoding
    $ErrorActionPreference = $previousErrorAction

    $lastExitCode = $kiloExit
    $headAfter = (git rev-parse HEAD).Trim()
    $postStatus = (node $QueueHelper status --json | Out-String) | ConvertFrom-Json
    $taskCreated = ($postStatus.totalTasks -gt $preStatus.totalTasks)

    if ($postStatus.inProgressCount -gt 0) {
      if ($kiloExit -eq 0 -and $headAfter -ne $headBefore) {
        $shortSha = (git rev-parse --short HEAD).Trim()
        node $QueueHelper complete --commit-sha $shortSha --notes "Finalized by runner after session exit" | Out-Null
        Write-SchedulerLog "Marked task complete with local commit $shortSha."
        $consecutiveFailures = 0
      } else {
        node $QueueHelper fail --error "kilo run exited with code $kiloExit; see $sessionLog" | Out-Null
        Write-SchedulerLog "Marked incomplete task failed (kiloExit=$kiloExit). See $sessionLog"
        $consecutiveFailures += 1
      }
    } elseif ($taskCreated) {
      if ($postStatus.previousTask -and $postStatus.previousTask.status -eq 'completed') {
        $consecutiveFailures = 0
        Write-SchedulerLog "Task #$($postStatus.previousTask.taskNumber) completed (commit=$($postStatus.previousTask.commitSha)). Log: $sessionLog"
      } else {
        $consecutiveFailures += 1
        Write-SchedulerLog "Task #$($postStatus.previousTask.taskNumber) ended with status '$($postStatus.previousTask.status)'. Log: $sessionLog"
      }
    } else {
      $noInsights = $false
      if (Test-Path $sessionLog) {
        $noInsights = [bool](Select-String -Path $sessionLog -Pattern 'STITCH_LOOP_STATUS:\s*NO_REMAINING_INSIGHTS' -Quiet)
      }
      if ($noInsights -and $kiloExit -eq 0) {
        Write-SchedulerLog "All active Stitch Loop insights are processed. Stopping loop cleanly. Log: $sessionLog"
        if ($Continuous) {
          Set-LoopControl -Active $false -Reason 'no-remaining-insights'
        }
        break
      }
      if ($kiloExit -ne 0) {
        $consecutiveFailures += 1
      }
      Write-SchedulerLog "Kilo session finished without creating a new task (exit=$kiloExit). Log: $sessionLog"
    }

    if (-not $Continuous) {
      break
    }

    if ($consecutiveFailures -ge $MaxConsecutiveFailures) {
      Write-SchedulerLog "Stopping continuous loop after $consecutiveFailures consecutive failures."
      Set-LoopControl -Active $false -Reason 'consecutive-failures'
      break
    }

    if (-not (Read-LoopControl)) {
      Write-SchedulerLog 'Loop stop requested after completing current task. Exiting cleanly.'
      break
    }

    Write-SchedulerLog "Cooldown ${CooldownSeconds}s before starting next Stitch Loop task..."
    $elapsed = 0
    while ($elapsed -lt $CooldownSeconds) {
      if (-not (Read-LoopControl)) {
        break
      }
      Start-Sleep -Seconds 2
      $elapsed += 2
    }
  }

  exit $lastExitCode
} finally {
  Release-RunnerLock
}
