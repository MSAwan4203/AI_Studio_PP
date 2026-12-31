import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const DEFAULT_QUEUE_PATH = resolve(process.cwd(), '.kilo/stitch-tasks.json');
const DEFAULT_MARKDOWN_PATH = resolve(process.cwd(), '.kilo/stitch-tasks.md');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function getPaths(args) {
  const jsonPath = resolve(String(args['queue-file'] || DEFAULT_QUEUE_PATH));
  const mdPath = resolve(String(args['markdown-file'] || DEFAULT_MARKDOWN_PATH));
  return { jsonPath, mdPath };
}

function emptyQueue() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    tasks: [],
  };
}

function readQueue(jsonPath) {
  if (!existsSync(jsonPath)) {
    return emptyQueue();
  }
  const raw = readFileSync(jsonPath, 'utf8');
  if (!raw.trim()) {
    throw new Error(`Task queue file is empty: ${jsonPath}`);
  }
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.tasks)) {
    throw new Error(`Invalid task queue format in ${jsonPath}: expected { tasks: [] }`);
  }
  return parsed;
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tempPath, content, 'utf8');
  renameSync(tempPath, filePath);
}

function renderMarkdown(queue) {
  const lines = [
    '# Stitch Loop Auto-Task Queue',
    '',
    `Updated: ${queue.updatedAt}`,
    '',
    '| # | Status | Priority | Stitch Issue | Title | Commit | Started | Completed | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  if (queue.tasks.length === 0) {
    lines.push('| - | ready | - | - | No tasks pulled yet | - | - | - | Waiting for first run |');
  } else {
    for (const task of queue.tasks) {
      const safeTitle = String(task.title || '').replace(/\|/g, '\\|');
      const notes = String(task.error || task.notes || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      lines.push(
        `| ${task.taskNumber} | ${task.status} | ${task.priority || '-'} | ${task.stitchInsightId || '-'} | ${safeTitle} | ${task.commitSha || '-'} | ${task.startedAt || '-'} | ${task.completedAt || '-'} | ${notes || '-'} |`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

function saveQueue(queue, jsonPath, mdPath) {
  queue.updatedAt = new Date().toISOString();
  writeAtomic(jsonPath, `${JSON.stringify(queue, null, 2)}\n`);
  writeAtomic(mdPath, renderMarkdown(queue));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function summarizeStatus(queue) {
  const tasks = queue.tasks;
  const previousTask = tasks.length > 0 ? tasks[tasks.length - 1] : null;
  const inProgressTasks = tasks.filter((t) => t.status === 'in_progress');
  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const failedCount = tasks.filter((t) => t.status === 'failed').length;
  const canStart = inProgressTasks.length === 0;
  const processedInsightIds = tasks
    .map((t) => t.stitchInsightId)
    .filter((id) => typeof id === 'string' && id.length > 0);

  return {
    canStart,
    totalTasks: tasks.length,
    completedCount,
    failedCount,
    inProgressCount: inProgressTasks.length,
    previousTask,
    processedInsightIds,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'status';
  const { jsonPath, mdPath } = getPaths(args);

  if (command === 'init') {
    const queue = readQueue(jsonPath);
    saveQueue(queue, jsonPath, mdPath);
    console.log(JSON.stringify({ initialized: true, jsonPath, mdPath, ...summarizeStatus(queue) }));
    return;
  }

  if (command === 'status') {
    const queue = readQueue(jsonPath);
    const summary = summarizeStatus(queue);
    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `canStart=${summary.canStart} total=${summary.totalTasks} completed=${summary.completedCount} in_progress=${summary.inProgressCount} failed=${summary.failedCount}`,
      );
      if (summary.previousTask) {
        console.log(
          `previous=#${summary.previousTask.taskNumber} [${summary.previousTask.status}] ${summary.previousTask.title}`,
        );
      }
    }
    return;
  }

  if (command === 'reconcile-stale') {
    const queue = readQueue(jsonPath);
    let changed = false;
    for (const task of queue.tasks) {
      if (task.status === 'in_progress') {
        const pid = Number(task.runnerPid || 0);
        if (!pid || !isPidAlive(pid)) {
          task.status = 'failed';
          task.completedAt = new Date().toISOString();
          task.error = 'Runner process exited before task completed';
          changed = true;
        }
      }
    }
    if (changed) {
      saveQueue(queue, jsonPath, mdPath);
    }
    console.log(JSON.stringify({ reconciled: changed, ...summarizeStatus(queue) }));
    return;
  }

  if (command === 'start') {
    const queue = readQueue(jsonPath);
    const summary = summarizeStatus(queue);
    if (!summary.canStart) {
      const blocking = summary.previousTask;
      console.error(
        `Cannot start new task: previous task #${blocking?.taskNumber} (${blocking?.title}) is still ${blocking?.status}`,
      );
      process.exit(2);
    }

    const insightId = String(args['insight-id'] || '').trim();
    const title = String(args.title || '').trim();
    if (!insightId || !title) {
      console.error('Missing required --insight-id or --title');
      process.exit(1);
    }

    const nextNumber = queue.tasks.length + 1;
    const runnerPidRaw = args.pid ?? process.env.KILO_RUNNER_PID ?? 0;
    const runnerPid = Number(runnerPidRaw) || 0;
    const task = {
      id: `task-${nextNumber}-${Date.now()}`,
      taskNumber: nextNumber,
      stitchInsightId: insightId,
      stitchSolutionId: args['solution-id'] ? String(args['solution-id']).trim() : null,
      priority: args.priority ? String(args.priority).trim() : 'P1',
      title,
      status: 'in_progress',
      runnerPid,
      sessionTitle: args['session-title']
        ? String(args['session-title']).trim()
        : process.env.KILO_SESSION_TITLE || null,
      startedAt: new Date().toISOString(),
      completedAt: null,
      commitSha: null,
      notes: args.notes ? String(args.notes).trim() : null,
      error: null,
    };
    queue.tasks.push(task);
    saveQueue(queue, jsonPath, mdPath);
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  if (command === 'complete') {
    const queue = readQueue(jsonPath);
    const id = String(args.id || '').trim();
    const task = id
      ? queue.tasks.find((t) => t.id === id)
      : [...queue.tasks].reverse().find((t) => t.status === 'in_progress');
    if (!task) {
      console.error(`Task not found for completion: ${id || 'latest in_progress'}`);
      process.exit(1);
    }
    task.status = 'completed';
    task.completedAt = new Date().toISOString();
    if (args['commit-sha']) {
      task.commitSha = String(args['commit-sha']).trim();
    }
    if (args.notes) {
      task.notes = String(args.notes).trim();
    }
    task.error = null;
    saveQueue(queue, jsonPath, mdPath);
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  if (command === 'fail') {
    const queue = readQueue(jsonPath);
    const id = String(args.id || '').trim();
    const task = id
      ? queue.tasks.find((t) => t.id === id)
      : [...queue.tasks].reverse().find((t) => t.status === 'in_progress');
    if (!task) {
      console.error(`Task not found to mark failed: ${id || 'latest in_progress'}`);
      process.exit(1);
    }
    task.status = 'failed';
    task.completedAt = new Date().toISOString();
    task.error = String(args.error || 'Task failed').trim();
    saveQueue(queue, jsonPath, mdPath);
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main();
