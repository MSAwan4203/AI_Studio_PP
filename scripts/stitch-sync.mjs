import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, basename, extname, resolve } from 'node:path';

const STITCH_WORKSPACE = process.env.STITCH_WORKSPACE;
if (!STITCH_WORKSPACE) {
  throw new Error(
    'STITCH_WORKSPACE environment variable is required (set it to your Stitch Loop workspace ID)',
  );
}
const PROJECT_ROOT = resolve(process.cwd());

const DRY_RUN = process.argv.includes('--dry-run');
const LIVE = !DRY_RUN;
const VERBOSE = process.argv.includes('--verbose');

function log(...args) {
  if (VERBOSE || DRY_RUN) {
    console.log('[stitch-sync]', ...args);
  }
}

function runStitch(args, { parseJson = false, throwOnError = true } = {}) {
  log('$ stitch', args.join(' '));
  let output;
  try {
    output = execFileSync('stitch', args, {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    }).trim();
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const message = stderr || stdout || err.message;
    if (throwOnError) {
      throw new Error(`stitch ${args.join(' ')} failed: ${message}`);
    }
    return { ok: false, error: message, stdout, stderr };
  }
  if (parseJson && output) {
    try {
      return JSON.parse(output);
    } catch (err) {
      throw new Error(`stitch ${args.join(' ')} returned non-JSON: ${output}`);
    }
  }
  return output;
}

function validatePayloadShape(payload) {
  const required = ['dataSource', 'description', 'data'];
  for (const field of required) {
    if (!(field in payload)) {
      throw new Error(`payload missing required field: ${field}`);
    }
  }
  if (typeof payload.dataSource !== 'string' || !payload.dataSource) {
    throw new Error('dataSource must be a non-empty string');
  }
  if (typeof payload.description !== 'string' || !payload.description) {
    throw new Error('description must be a non-empty string');
  }
  if (payload.data === undefined) {
    throw new Error('data must be defined');
  }
  return true;
}

function buildContextPayload({ dataSource, description, data, schema, annotations, expireTime }) {
  const payload = {
    dataSource,
    description,
    data,
  };
  if (schema) payload.schema = schema;
  if (annotations) payload.annotations = annotations;
  if (expireTime) payload.expireTime = expireTime;
  validatePayloadShape(payload);
  return payload;
}

function dryRunValidate(payload) {
  if (!DRY_RUN) return;
  const json = JSON.stringify(payload);
  runStitch(['create', 'context', '--schema', '--dry-run'], {
    parseJson: false,
    throwOnError: true,
    input: json,
  });
  log('dry-run OK for dataSource:', payload.dataSource);
}

function createContext(payload) {
  const json = JSON.stringify(payload);
  if (DRY_RUN) {
    dryRunValidate(payload);
    return { dryRun: true, dataSource: payload.dataSource };
  }
  const result = runStitch(['create', 'context', '--json', json], { parseJson: true });
  log('created context for dataSource:', payload.dataSource);
  return result;
}

function editContext(contextId, payload) {
  const json = JSON.stringify(payload);
  if (DRY_RUN) {
    dryRunValidate(payload);
    return { dryRun: true, contextId, dataSource: payload.dataSource };
  }
  const result = runStitch(['edit', 'context', contextId, '--json', json], { parseJson: true });
  log('edited context', contextId, 'for dataSource:', payload.dataSource);
  return result;
}

function uploadFile(filePath) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    throw new Error(`file not found: ${abs}`);
  }
  if (DRY_RUN) {
    log('dry-run would upload file:', abs);
    return { dryRun: true, path: abs };
  }
  const result = runStitch(['upload', 'file', abs], { parseJson: true });
  log('uploaded file:', abs);
  return result;
}

/* -------------------------------------------------------------------------- */
/* Stream collectors — implement the ones you want to send (see plan).        */
/* Each returns an array of context-payload inputs.                            */
/* -------------------------------------------------------------------------- */

// TODO(USER): implement your chosen data streams here. Example skeleton:
// function collectBackendErrors() { return [{ dataSource: 'backend.errors', description: '...', data: {...} }]; }

// Placeholder: no streams wired yet. Add your collectors below and register
// them in STREAM_COLLECTORS to send real data.
const STREAM_COLLECTORS = {
  // 'backend.errors': collectBackendErrors,
  // 'shell.outputs': collectShellOutputs,
  // 'session.transcripts': collectSessionTranscripts,
  // 'usage.analytics': collectUsageAnalytics,
  // 'mcp.calls': collectMcpCalls,
};

function collectAllStreams() {
  const records = [];
  for (const [name, collector] of Object.entries(STREAM_COLLECTORS)) {
    try {
      const payloads = collector() || [];
      for (const p of payloads) {
        records.push({ stream: name, ...p });
      }
    } catch (err) {
      console.error(`[stitch-sync] stream '${name}' collection failed:`, err.message);
    }
  }
  return records;
}

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

function main() {
  const records = collectAllStreams();

  if (records.length === 0) {
    log('no stream records collected; nothing to send');
    console.log(
      DRY_RUN
        ? 'Dry-run complete: no streams configured. Add collectors to STREAM_COLLECTORS in scripts/stitch-sync.mjs'
        : 'No streams configured. Add collectors to STREAM_COLLECTORS in scripts/stitch-sync.mjs',
    );
    return 0;
  }

  log(
    `collected ${records.length} record(s) across ${new Set(records.map((r) => r.stream)).size} stream(s)`,
  );

  let sent = 0;
  let failed = 0;

  for (const record of records) {
    const { stream, ...payloadInput } = record;
    const payload = buildContextPayload({
      dataSource: `stitch-loop:${stream}`,
      description: payloadInput.description || `${stream} snapshot`,
      data: payloadInput.data,
      schema: payloadInput.schema,
      annotations: payloadInput.annotations,
      expireTime: payloadInput.expireTime,
    });

    try {
      dryRunValidate(payload);
      if (LIVE) {
        const created = createContext(payload);
        // Refresh a rolling snapshot in place if an existing context id is provided
        if (payloadInput.contextId) {
          editContext(payloadInput.contextId, payload);
        }
      }
      sent++;
    } catch (err) {
      failed++;
      console.error(`[stitch-sync] failed to send stream '${stream}':`, err.message);
    }
  }

  // Optional: upload local files/documents listed under STITCH_UPLOAD_FILES
  const uploadFiles = (process.env.STITCH_UPLOAD_FILES || '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  for (const file of uploadFiles) {
    try {
      uploadFile(file);
    } catch (err) {
      failed++;
      console.error(`[stitch-sync] failed to upload '${file}':`, err.message);
    }
  }

  const mode = DRY_RUN ? 'dry-run' : 'live';
  console.log(`[stitch-sync] ${mode}: sent=${sent} failed=${failed} workspace=${STITCH_WORKSPACE}`);

  return failed > 0 ? 1 : 0;
}

const exitCode = main();
process.exit(exitCode);
