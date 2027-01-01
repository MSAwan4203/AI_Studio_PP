import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path, { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  DEFAULT_LOCAL_FILE_READ_CHARS,
  MAX_LOCAL_FILE_READ_CHARS,
  MAX_LOCAL_FILE_WRITE_BYTES,
} from './contracts.mjs';
import { formatBytes } from './logger.mjs';
import { isBlockedPath, redactSecrets } from './sensitive-file-policy.mjs';

export function createFileToolHandlers({ logLine, allowedRoots = [] }) {
  const roots = allowedRoots.length > 0 ? allowedRoots : [process.cwd()];
  return [
    { name: 'local_file_stat', handle: createLocalFileStatResult },
    { name: 'local_file_read', handle: createLocalFileReadResult },
    { name: 'local_file_write', handle: (args) => createLocalFileWriteResult(args, logLine) },
  ];
}

function createLocalFileStatResult(args) {
  const inputPath = typeof args?.path === 'string' ? args.path.trim() : '';
  if (!inputPath) return toolError('path is required and must be a non-empty string.');

  try {
    const resolvedPath = resolveLocalPath(inputPath);
    const stat = safeStat(resolvedPath);
    return {
      content: [
        {
          type: 'text',
          text: stat
            ? `Local path exists: ${resolvedPath}`
            : `Local path does not exist: ${resolvedPath}`,
        },
      ],
      structuredContent: {
        ok: true,
        data: {
          path: resolvedPath,
          exists: Boolean(stat),
          isFile: stat?.isFile() === true,
          isDirectory: stat?.isDirectory() === true,
          sizeBytes: stat?.size ?? 0,
          modifiedAt: stat?.mtimeMs ?? null,
        },
      },
    };
  } catch (error) {
    return toolError(errorMessage(error));
  }
}

function createLocalFileReadResult(args) {
  const inputPath = typeof args?.path === 'string' ? args.path.trim() : '';
  if (!inputPath) return toolError('path is required and must be a non-empty string.');

  const start = typeof args?.start === 'number' && args.start >= 0 ? Math.floor(args.start) : 0;
  const maxChars =
    typeof args?.max_chars === 'number' && args.max_chars >= 1
      ? Math.min(Math.floor(args.max_chars), MAX_LOCAL_FILE_READ_CHARS)
      : DEFAULT_LOCAL_FILE_READ_CHARS;

  try {
    const resolvedPath = resolveLocalPath(inputPath);
    // Hard-block reads of sensitive files so remote LLMs never receive credentials.
    if (isBlockedPath(resolvedPath)) {
      return toolError(
        `Access denied by policy: "${inputPath}" matches a sensitive-file pattern and cannot be read.`,
      );
    }
    const stat = safeStat(resolvedPath);
    if (!stat || !stat.isFile()) throw new Error(`Local file is not readable: ${resolvedPath}`);

    const { content, totalChars, charsRead } = readTextFileWindow(resolvedPath, start, maxChars);
    const { redacted: redactedContent, hasRedactions } = redactSecrets(content);
    const nextStart = start + charsRead;
    return {
      content: [
        {
          type: 'text',
          text: `Read ${redactedContent.length} characters from ${resolvedPath}`,
        },
      ],
      structuredContent: {
        ok: true,
        data: {
          path: resolvedPath,
          content: redactedContent,
          start,
          nextStart,
          maxChars,
          totalChars,
          truncated: nextStart < totalChars,
          redacted: hasRedactions,
        },
      },
    };
  } catch (error) {
    return toolError(errorMessage(error));
  }
}

function createLocalFileWriteResult(args, logLine) {
  const inputPath = typeof args?.path === 'string' ? args.path.trim() : '';
  if (!inputPath) return toolError('path is required and must be a non-empty string.');
  if (typeof args?.content !== 'string')
    return toolError('content is required and must be a string.');

  try {
    const resolvedPath = resolveLocalPath(inputPath);
    const content = args.content;
    const contentBytes = Buffer.byteLength(content, 'utf8');
    if (contentBytes > MAX_LOCAL_FILE_WRITE_BYTES) {
      logLine(
        `local_file_write REJECTED path=${resolvedPath} contentBytes=${contentBytes} limit=${MAX_LOCAL_FILE_WRITE_BYTES}`,
      );
      throw new Error(
        `Content exceeds the local file write limit (${formatBytes(contentBytes)} > ${formatBytes(MAX_LOCAL_FILE_WRITE_BYTES)}). Write the file in chunks: send the first section now, then call local_file_write again with append=true for each remaining section.`,
      );
    }

    const append = args?.append === true;
    const createDirectories = args?.create_directories !== false;
    const parentDir = dirname(resolvedPath);
    if (createDirectories) mkdirSync(parentDir, { recursive: true });
    else if (!safeStat(parentDir)?.isDirectory())
      throw new Error(`Parent directory does not exist: ${parentDir}`);

    writeFileSync(resolvedPath, content, { encoding: 'utf8', flag: append ? 'a' : 'w' });
    const sizeAfter = safeStat(resolvedPath)?.size ?? null;
    const sizeMatch =
      sizeAfter === null ? false : append ? sizeAfter >= contentBytes : sizeAfter === contentBytes;
    logLine(
      `local_file_write OK path=${resolvedPath} append=${append} bytesWritten=${contentBytes} sizeOnDisk=${sizeAfter} sizeMatch=${sizeMatch}`,
    );

    return {
      content: [
        {
          type: 'text',
          text: `${append ? 'Appended' : 'Wrote'} ${contentBytes} bytes to ${resolvedPath}`,
        },
      ],
      structuredContent: {
        ok: true,
        data: {
          path: resolvedPath,
          append,
          bytesWritten: contentBytes,
          sizeBytes: sizeAfter ?? contentBytes,
        },
      },
    };
  } catch (error) {
    logLine(`local_file_write ERROR path=${inputPath} error=${errorMessage(error)}`);
    return toolError(errorMessage(error));
  }
}

export function resolveLocalPath(input, allowedRoots = []) {
  const trimmed = input.trim();
  let resolved;
  if (trimmed === '~') resolved = homedir();
  else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\'))
    resolved = resolve(homedir(), trimmed.slice(2));
  else resolved = resolve(trimmed);

  // Resolve symlinks so a symlink cannot escape the allowed roots.
  let realResolved;
  try {
    realResolved = realpathSync(resolved);
  } catch {
    realResolved = resolved;
  }

  // Enforce root confinement: the resolved path must be within one of the
  // allowed roots. When no roots are configured, fall back to process.cwd().
  const roots = allowedRoots.length > 0 ? allowedRoots : [process.cwd()];
  const realRoots = roots.map((root) => {
    try {
      return realpathSync(root);
    } catch {
      return root;
    }
  });

  const isWithinRoot = realRoots.some((root) => {
    const rootWithSep = root.endsWith(sep) ? root : root + sep;
    return realResolved === root || realResolved.startsWith(rootWithSep);
  });

  if (!isWithinRoot) {
    throw new Error(`Path "${input}" is outside the allowed workspace roots.`);
  }

  return resolved;
}

export function resolveUnderRoot(rootPath, relativePath) {
  const resolved = resolve(rootPath, relativePath);
  const rel = relative(rootPath, resolved);
  if (rel.startsWith('..') || rel === '..' || isAbsolute(rel)) {
    throw new Error(`Path escapes local Skill root: ${relativePath}`);
  }
  return resolved;
}

export function readTextFile(filePath) {
  return readFileSync(filePath, 'utf8');
}

// Read text file windows on-demand to avoid reading the entire file into memory ( prevent OOM ).
// Return { content: window string(≤maxChars chars), totalChars: total file chars }.
export function readTextFileWindow(filePath, startChar, maxChars) {
  const stat = safeStat(filePath);
  if (!stat || !stat.isFile()) throw new Error(`Local file is not readable: ${filePath}`);
  const totalBytes = stat.size;
  if (totalBytes === 0) return { content: '', totalChars: 0, charsRead: 0 };

  const fd = openSync(filePath, 'r');
  try {
    const chunkSize = 64 * 1024;

    // Locate starting byte offset (UTF-8 variable length; with sequential read cache to avoid O(N^2)).
    let bytePos = 0;
    let charPos = 0;
    const cached = readWindowPosCache.get(filePath);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size &&
      startChar >= cached.charPos
    ) {
      bytePos = cached.bytePos;
      charPos = cached.charPos;
    }
    while (bytePos < totalBytes && charPos < startChar) {
      const want = Math.min(chunkSize, totalBytes - bytePos);
      const buf = Buffer.alloc(want);
      const got = readSync(fd, buf, 0, want, bytePos);
      if (got === 0) break;
      const atEof = bytePos + got >= totalBytes;
      // Scan only actual read bytes: Buffer.alloc zero-padding may misinterpret trailing 0x00 as characters in under-read.
      const { bytes: consumed, chars: added } = scanUtf8Chars(
        buf.subarray(0, got),
        startChar - charPos,
        atEof,
      );
      if (consumed === 0) break; // Deep defense: byte pointer not advancing terminates, preventing infinite loop
      charPos += added;
      // Use consumed to advance uniformly: using got would skip retreated trailing incomplete sequences, causing all subsequent windows to be misaligned.
      bytePos += consumed;
      if (charPos >= startChar) break;
    }
    if (charPos < startChar) {
      return {
        content: '',
        totalChars: getTotalCharCount(fd, totalBytes, filePath, stat),
        charsRead: 0,
      };
    }
    // When at limit, evict oldest entry (FIFO) to avoid clearing all hot caches at once.
    if (readWindowPosCache.size >= MAX_WINDOW_POS_CACHE) {
      const oldest = readWindowPosCache.keys().next().value;
      if (oldest !== undefined) readWindowPosCache.delete(oldest);
    }
    readWindowPosCache.set(filePath, { bytePos, charPos, mtimeMs: stat.mtimeMs, size: stat.size });

    // Read window [startChar, startChar + maxChars)
    let remaining = maxChars;
    let charsRead = 0;
    const parts = [];
    while (bytePos < totalBytes && remaining > 0) {
      const want = Math.min(chunkSize, totalBytes - bytePos);
      const buf = Buffer.alloc(want);
      const got = readSync(fd, buf, 0, want, bytePos);
      if (got === 0) break;
      const atEof = bytePos + got >= totalBytes;
      // Same: scan only actual read bytes, and when not at EOF, retreat trailing incomplete multi-byte sequences.
      const { bytes: consumed, chars: added } = scanUtf8Chars(
        buf.subarray(0, got),
        remaining,
        atEof,
      );
      if (consumed === 0) break; // Deep defense: byte pointer not advancing terminates, preventing infinite loop
      parts.push(buf.subarray(0, consumed));
      remaining -= added;
      charsRead += added;
      bytePos += consumed;
    }
    const text = Buffer.concat(parts).toString('utf8');
    const windowChars = Array.from(text).slice(0, Math.max(0, maxChars));
    const windowContent = windowChars.join('');
    const totalChars = getTotalCharCount(fd, totalBytes, filePath, stat);
    return { content: windowContent, totalChars, charsRead: windowChars.length };
  } finally {
    closeSync(fd);
  }
}

// Scan buffer, return "bytes for first maxChars chars" and "actual char count" (may be less than maxChars if buffer insufficient).
// Cross-buffer character continuity is guaranteed by UTF-8 byte prefix rules: continuation bytes(0x80-0xBF) are not counted as characters.

// When atEof=true, this buffer is at file end: incomplete sequences at end are treated as corrupted data, preserved without silent dropping.
// When atEof=false, trailing incomplete multi-byte sequences must be retreated. Otherwise when a character's first byte happens to fall at the buffer
// last byte, the inner while's i < bytes.length is immediately false, continuation bytes are not included, and returned bytes
// contain an isolated primary byte, Buffer.concat().toString("utf8") decodes it to U+FFFD; simultaneously bytePos
// stops in the middle of a character, causing subsequent window start positions to be misaligned.
function scanUtf8Chars(bytes, maxChars, atEof = false) {
  let i = 0;
  let chars = 0;
  while (i < bytes.length && chars < maxChars) {
    if ((bytes[i] & 0xc0) !== 0x80) {
      chars++;
      if (chars === maxChars) {
        i++;
        while (i < bytes.length && (bytes[i] & 0xc0) === 0x80) i++;
        break;
      }
    }
    i++;
  }
  if (atEof) return { bytes: i, chars };
  const rollback = incompleteTailBytes(bytes, i);
  return rollback > 0 ? { bytes: i - rollback, chars: chars - 1 } : { bytes: i, chars };
}

// Return bytes[0, end) trailing incomplete multi-byte sequence byte count; returns 0 if sequence is complete.
// UTF-8 single character max 4 bytes, so at most 3 continuation bytes need to be looked back.
function incompleteTailBytes(bytes, end) {
  let k = end - 1;
  let continuation = 0;
  while (k >= 0 && continuation < 3 && (bytes[k] & 0xc0) === 0x80) {
    k--;
    continuation++;
  }
  if (k < 0) return 0;
  const lead = bytes[k];
  const need = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
  return continuation + 1 < need ? continuation + 1 : 0;
}

// Sequential read position cache: records (path -> scanned bytes/char offset) so auto read per window only scans incremental new content.
// L1 upper bound protection: for long-running host process reading many different files, avoids Map infinite growth leading to memory leak.
const MAX_WINDOW_POS_CACHE = 1024;
const readWindowPosCache = new Map();
const MAX_FILE_CHAR_CACHE = 1024;
const fileCharCountCache = new Map();

function getTotalCharCount(fd, totalBytes, path, stat) {
  const cached = fileCharCountCache.get(path);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.count;
  let count = 0;
  let bytePos = 0;
  const chunkSize = 256 * 1024;
  const buf = Buffer.alloc(chunkSize);
  while (bytePos < totalBytes) {
    const want = Math.min(chunkSize, totalBytes - bytePos);
    const got = readSync(fd, buf, 0, want, bytePos);
    if (got === 0) break;
    for (let j = 0; j < got; j++) if ((buf[j] & 0xc0) !== 0x80) count++;
    bytePos += got;
  }
  // When at limit, evict oldest entry (FIFO) to avoid clearing all hot caches at once.
  if (fileCharCountCache.size >= MAX_FILE_CHAR_CACHE) {
    const oldest = fileCharCountCache.keys().next().value;
    if (oldest !== undefined) fileCharCountCache.delete(oldest);
  }
  fileCharCountCache.set(path, { count, mtimeMs: stat.mtimeMs, size: stat.size });
  return count;
}

export function safeReadDirectory(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingPathError(error)) return [];
    throw error;
  }
}

export function safeStat(path) {
  try {
    return statSync(path);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

function isMissingPathError(error) {
  return (
    error && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

function toolError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}