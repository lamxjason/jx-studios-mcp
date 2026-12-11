import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { inflateRawSync } from 'node:zlib';

export const DEFAULT_MCP_ENDPOINT = 'https://jxstudios.ca/api/mcp';

export function defaultDawDir() {
  return join(homedir(), 'Music', 'Jx Studios');
}

export function expandTildePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return defaultDawDir();
  const trimmed = rawPath.trim();
  if (!trimmed) return defaultDawDir();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function parseBridgeCliArgs(argv = [], env = process.env) {
  let token = (env.JXSTUDIOS_MCP_TOKEN || env.JX_MCP_TOKEN || '').trim();
  let endpoint = (env.JXSTUDIOS_MCP_ENDPOINT || env.JX_MCP_URL || DEFAULT_MCP_ENDPOINT).trim();
  let dawDir = (env.JXSTUDIOS_DAW_DIR || defaultDawDir()).trim();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--token' && argv[i + 1]) {
      token = argv[i + 1].trim();
      i += 1;
    } else if (arg.startsWith('--token=')) {
      token = arg.slice('--token='.length).trim();
    } else if (arg === '--endpoint' && argv[i + 1]) {
      endpoint = argv[i + 1].trim();
      i += 1;
    } else if (arg.startsWith('--endpoint=')) {
      endpoint = arg.slice('--endpoint='.length).trim();
    } else if (arg === '--daw-dir' && argv[i + 1]) {
      dawDir = argv[i + 1].trim();
      i += 1;
    } else if (arg.startsWith('--daw-dir=')) {
      dawDir = arg.slice('--daw-dir='.length).trim();
    }
  }

  return {
    token,
    endpoint: endpoint || DEFAULT_MCP_ENDPOINT,
    dawDir: resolve(expandTildePath(dawDir || defaultDawDir())),
  };
}

export function sanitizeFolderSegment(rawName, fallback = 'Jx-Session') {
  if (!rawName || typeof rawName !== 'string') return fallback;
  const cleaned = rawName
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function sanitizeFilename(rawName, fallback = 'sound-asset.wav') {
  if (!rawName || typeof rawName !== 'string') return fallback;
  const base = rawName.split(/[/\\]/).pop() || '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

/**
 * Resolves `<dawRoot>/<sessionFolder>/<relOrFilename>` and strictly enforces containment
 * inside `dawRoot` so traversal (`../`, absolute paths, null bytes) is rejected.
 */
export function resolveSafeDawTargetPath(dawRoot, sessionFolder, filename) {
  const rootResolved = resolve(dawRoot);
  if (
    !filename ||
    typeof filename !== 'string' ||
    /[\u0000-\u001f\u007f]/.test(filename) ||
    filename.includes('\\') ||
    isAbsolute(filename) ||
    /^[a-zA-Z]:/.test(filename)
  ) {
    throw new Error(`Unsafe DAW target filename rejected: ${String(filename)}`);
  }

  const parts = filename.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Path traversal rejected in DAW filename: ${filename}`);
  }

  const safeSession = sanitizeFolderSegment(sessionFolder, 'Jx-Session');
  const sessionDir = resolve(rootResolved, safeSession);
  const relSession = relative(rootResolved, sessionDir);
  if (!relSession || relSession.startsWith('..') || isAbsolute(relSession)) {
    throw new Error(`Unsafe DAW session folder rejected: ${sessionFolder}`);
  }

  const targetPath = resolve(sessionDir, ...parts);
  const relTarget = relative(rootResolved, targetPath);
  if (
    !relTarget ||
    relTarget.startsWith('..') ||
    isAbsolute(relTarget) ||
    !targetPath.startsWith(rootResolved + sep)
  ) {
    throw new Error(`Path traversal rejected outside DAW root: ${targetPath}`);
  }

  return { rootResolved, sessionDir, targetPath };
}

export function writeFileAtomic(destPath, buffer) {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, buffer);
  renameSync(tmpPath, destPath);
}

/**
 * Pure-Node ZIP entry extractor for sync_session_pack buffers with ZipSlip protection.
 */
export function extractSessionZipToDir(zipBuf, dawRoot, sessionFolder) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Invalid ZIP buffer received from session-pack endpoint');
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 22 - 65535);
  for (let off = zipBuf.length - 22; off >= minOffset; off -= 1) {
    if (zipBuf.readUInt32LE(off) === 0x06054b50) {
      const commentLen = zipBuf.readUInt16LE(off + 20);
      if (off + 22 + commentLen === zipBuf.length) {
        eocdOffset = off;
        break;
      }
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid session ZIP: EOCD not found');

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  const writtenFiles = [];

  for (let i = 0; i < totalEntries; i += 1) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory header at entry ${i}`);
    }
    const flags = zipBuf.readUInt16LE(cursor + 8);
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const rawName = zipBuf.toString((flags & 0x0800) !== 0 ? 'utf8' : 'latin1', nameStart, nameStart + nameLen);
    cursor = nameStart + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue;

    // Reject any traversal segments, backslashes, control chars, or absolute paths BEFORE stripping leading folder
    if (
      /[\u0000-\u001f\u007f]/.test(rawName) ||
      rawName.includes('\\') ||
      rawName.startsWith('/') ||
      /^[a-zA-Z]:/.test(rawName)
    ) {
      throw new Error(`Path traversal rejected in ZIP entry: ${rawName}`);
    }
    const rawParts = rawName.split('/');
    if (rawParts.some((seg) => seg === '..' || seg === '.' || !seg)) {
      throw new Error(`Path traversal rejected in ZIP entry: ${rawName}`);
    }

    // Strip leading session folder if ZIP already nested inside <session>/
    const relativeName = rawParts.length > 1 ? rawParts.slice(1).join('/') : rawParts[0];
    const { targetPath } = resolveSafeDawTargetPath(dawRoot, sessionFolder, relativeName);

    if (zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header for ${rawName}`);
    }
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = zipBuf.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(slice) : method === 8 ? inflateRawSync(slice) : null;
    if (!data) throw new Error(`Unsupported compression method ${method} for ${rawName}`);
    if (data.length !== uncompressedSize) {
      throw new Error(`Size mismatch extracting ${rawName}`);
    }

    writeFileAtomic(targetPath, data);
    writtenFiles.push(targetPath);
  }

  return writtenFiles;
}

export const LOCAL_DAW_TOOLS = [
  {
    name: 'save_sound_to_daw',
    description:
      'Fetch a licensed, forensically watermarked Jx Studios stem and write it directly into your local DAW directory (default ~/Music/Jx Studios/<Session>/).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['assetId'],
      properties: {
        assetId: { type: 'string', description: 'Canonical asset ID from search_sounds.' },
        sessionName: { type: 'string', description: 'Subfolder name inside your DAW directory.' },
        projectName: { type: 'string', description: 'Alias for sessionName.' },
      },
    },
  },
  {
    name: 'sync_session_pack',
    description:
      'Build a harmonically locked session pack remotely and extract all watermarked stems + LICENSE_PROOF.json directly into your local DAW directory (~/Music/Jx Studios/<Session>/).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kitSlug: { type: 'string', description: 'Optional canonical kit slug filter.' },
        key: { type: 'string', description: 'Musical key or Camelot target.' },
        bpm: { type: 'number', description: 'Target project BPM.' },
        genre: { type: 'string', description: 'Optional genre filter.' },
        sessionName: { type: 'string', description: 'Session subfolder inside your DAW directory.' },
        royaltyFreeOnly: { type: 'boolean', description: 'Exclude clearance-required kits (default true).' },
        limit: { type: 'number', description: 'Max stems to sync (1-12, default 8).' },
      },
    },
  },
];

function extractSseJsonPayloads(rawText) {
  const out = [];
  const blocks = rawText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) continue;
    const joined = dataLines.join('\n').trim();
    if (!joined || joined === '[DONE]') continue;
    try {
      out.push(JSON.parse(joined));
    } catch {
      // Ignore malformed SSE chunks
    }
  }
  return out;
}

export function createBridgeDispatcher(config, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const writeStdout = deps.writeStdout || ((line) => process.stdout.write(`${line}\n`));

  function sendJson(obj) {
    writeStdout(JSON.stringify(obj));
  }

  function sendError(id, code, message, data) {
    sendJson({
      jsonrpc: '2.0',
      id: id ?? null,
      error: data !== undefined ? { code, message, data } : { code, message },
    });
  }

  async function callRemoteRpc(msg) {
    const response = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${config.token}`,
        'User-Agent': 'jxstudios-mcp-bridge/1.0.0',
      },
      body: JSON.stringify(msg),
    });

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const rawBody = await response.text();

    if (contentType.includes('text/event-stream')) {
      const events = extractSseJsonPayloads(rawBody);
      if (events.length > 0) return { response, parsed: events[0], allEvents: events };
    }

    if (rawBody.trim()) {
      try {
        return { response, parsed: JSON.parse(rawBody), allEvents: null };
      } catch {
        // handled below
      }
    }

    return { response, parsed: null, allEvents: null };
  }

  async function handleSaveSoundToDaw(msg) {
    const args = msg.params?.arguments || {};
    const assetId = typeof args.assetId === 'string' ? args.assetId.trim() : '';
    if (!assetId) {
      sendError(msg.id, -32602, 'assetId is required for save_sound_to_daw.');
      return;
    }

    const sessionName =
      (typeof args.sessionName === 'string' && args.sessionName.trim()) ||
      (typeof args.projectName === 'string' && args.projectName.trim()) ||
      'Jx-Session';

    const { response, parsed } = await callRemoteRpc({
      jsonrpc: '2.0',
      id: msg.id,
      method: 'tools/call',
      params: {
        name: 'fetch_licensed_asset',
        arguments: { assetId, projectName: sessionName },
      },
    });

    if (!parsed || parsed.error || !parsed.result?.structuredContent?.downloadUrl) {
      sendJson(
        parsed && parsed.jsonrpc === '2.0'
          ? parsed
          : {
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: response.status === 403 ? -32003 : -32000,
                message: parsed?.error?.message || 'Unable to fetch licensed asset from Jx Studios.',
              },
            },
      );
      return;
    }

    const data = parsed.result.structuredContent;
    const dlRes = await fetchImpl(data.downloadUrl, { method: 'GET' });
    if (!dlRes.ok) {
      sendError(msg.id, -32000, `Failed downloading stem (${dlRes.status}).`);
      return;
    }

    const buf = Buffer.from(await dlRes.arrayBuffer());
    const rawFilename =
      data.asset?.storageKey?.split('/').pop() ||
      `${assetId.replace(/[^a-zA-Z0-9._-]+/g, '_')}.${data.asset?.format || 'wav'}`;
    const safeFile = sanitizeFilename(rawFilename);
    const { targetPath, sessionDir } = resolveSafeDawTargetPath(config.dawDir, sessionName, safeFile);

    writeFileAtomic(targetPath, buf);

    const payload = {
      savedPath: targetPath,
      sessionDir,
      filename: safeFile,
      bytesWritten: buf.length,
      assetId: data.asset?.assetId || assetId,
      receiptId: data.licenseProof?.receiptId || null,
      verifyUrl: data.licenseProof?.verifyUrl || null,
      quotaRemaining: data.quotaRemaining ?? 0,
    };

    sendJson({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      },
    });
  }

  async function handleSyncSessionPack(msg) {
    const args = msg.params?.arguments || {};
    const sessionName =
      (typeof args.sessionName === 'string' && args.sessionName.trim()) ||
      `Jx-Session-${Date.now()}`;

    const { response, parsed } = await callRemoteRpc({
      jsonrpc: '2.0',
      id: msg.id,
      method: 'tools/call',
      params: {
        name: 'build_session_pack',
        arguments: { ...args, sessionName },
      },
    });

    if (!parsed || parsed.error || !parsed.result?.structuredContent?.downloadUrl) {
      sendJson(
        parsed && parsed.jsonrpc === '2.0'
          ? parsed
          : {
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: response.status === 403 ? -32003 : -32000,
                message: parsed?.error?.message || 'Unable to build session pack.',
              },
            },
      );
      return;
    }

    const data = parsed.result.structuredContent;
    const dlRes = await fetchImpl(data.downloadUrl, { method: 'GET' });
    if (!dlRes.ok) {
      sendError(msg.id, -32000, `Failed downloading session pack (${dlRes.status}).`);
      return;
    }

    const zipBuf = Buffer.from(await dlRes.arrayBuffer());
    const extractedFiles = extractSessionZipToDir(zipBuf, config.dawDir, data.sessionName || sessionName);
    const { sessionDir } = resolveSafeDawTargetPath(
      config.dawDir,
      data.sessionName || sessionName,
      'LICENSE_PROOF.json',
    );

    const payload = {
      sessionName: data.sessionName || sessionName,
      sessionDir,
      extractedFiles,
      stemCount: data.stemCount,
      royaltyFree: data.royaltyFree,
      receiptId: data.receiptId,
      verifyUrl: data.verifyUrl,
      quotaRemaining: data.quotaRemaining ?? 0,
    };

    sendJson({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      },
    });
  }

  async function forwardMessage(msg) {
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const isNotification =
      !hasId || (typeof msg.method === 'string' && msg.method.startsWith('notifications/'));

    if (!config.token) {
      if (!isNotification) {
        sendError(
          msg.id,
          -32001,
          'JXSTUDIOS_MCP_TOKEN (or --token) is required. Generate a token at https://jxstudios.ca/account.',
        );
      }
      return;
    }

    try {
      if (!isNotification && msg.method === 'tools/call') {
        const toolName = msg.params?.name;
        if (toolName === 'save_sound_to_daw') {
          await handleSaveSoundToDaw(msg);
          return;
        }
        if (toolName === 'sync_session_pack') {
          await handleSyncSessionPack(msg);
          return;
        }
      }

      const { response, parsed, allEvents } = await callRemoteRpc(msg);

      if (isNotification) return;

      if (allEvents) {
        for (const evt of allEvents) {
          if (evt && typeof evt === 'object' && evt.id === null && hasId) {
            evt.id = msg.id;
          }
          sendJson(evt);
        }
        return;
      }

      if (parsed && typeof parsed === 'object') {
        if (parsed.jsonrpc === '2.0') {
          if (parsed.id === null && hasId) parsed.id = msg.id;
          if (
            msg.method === 'tools/list' &&
            parsed.result &&
            Array.isArray(parsed.result.tools)
          ) {
            const existingNames = new Set(parsed.result.tools.map((t) => t.name));
            const extras = LOCAL_DAW_TOOLS.filter((t) => !existingNames.has(t.name));
            parsed.result.tools = [...parsed.result.tools, ...extras];
          }
          sendJson(parsed);
          return;
        }
        if (parsed.error) {
          const errMessage =
            typeof parsed.error === 'string'
              ? parsed.error
              : parsed.error?.message || `HTTP ${response.status} from MCP server`;
          sendError(msg.id, response.status === 401 ? -32001 : -32000, errMessage);
          return;
        }
      }

      sendError(
        msg.id,
        response.status === 401 ? -32001 : response.status === 403 ? -32003 : -32000,
        `Unexpected MCP HTTP ${response.status} response.`,
      );
    } catch (err) {
      if (!isNotification) {
        const detail = err instanceof Error ? err.message : String(err);
        sendError(msg.id, -32000, `Bridge error contacting Jx Studios MCP server: ${detail}`);
      }
    }
  }

  return { forwardMessage, sendError };
}

export async function startMcpBridge(config) {
  const { forwardMessage, sendError } = createBridgeDispatcher(config);
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        sendError(null, -32700, 'Parse error: invalid JSON on stdin.');
        return;
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          sendError(null, -32600, 'Invalid Request: empty JSON-RPC batch.');
          return;
        }
        for (const item of parsed) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            await forwardMessage(item);
          } else {
            sendError(null, -32600, 'Invalid JSON-RPC request.');
          }
        }
        return;
      }

      if (!parsed || typeof parsed !== 'object') {
        sendError(null, -32600, 'Invalid JSON-RPC request.');
        return;
      }

      await forwardMessage(parsed);
    });
  });

  await new Promise((resolveClose) => {
    rl.once('close', resolveClose);
  });

  await queue;
}
