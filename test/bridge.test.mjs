import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  createBridgeDispatcher,
  extractSessionZipToDir,
  parseBridgeCliArgs,
  resolveSafeDawTargetPath,
} from '../src/bridge.mjs';

function buildSimpleZip(entries) {
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[i] = c >>> 0;
  }
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i += 1) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const compressed = e.compress ? deflateRawSync(raw) : raw;
    const method = e.compress ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local, compressed);
    cdParts.push(cd);
    offset += local.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('parseBridgeCliArgs resolves --token, --endpoint, --daw-dir and env fallbacks', () => {
  const cfg = parseBridgeCliArgs(
    ['--token', 'jxs_mcp_cli_test_12345', '--daw-dir', '/tmp/my-daw'],
    {},
  );
  assert.equal(cfg.token, 'jxs_mcp_cli_test_12345');
  assert.equal(cfg.endpoint, 'https://jxstudios.ca/api/mcp');
  assert.equal(cfg.dawDir, resolve('/tmp/my-daw'));

  const envCfg = parseBridgeCliArgs([], {
    JXSTUDIOS_MCP_TOKEN: 'jxs_mcp_env_999',
    JXSTUDIOS_MCP_ENDPOINT: 'https://staging.jxstudios.ca/api/mcp',
  });
  assert.equal(envCfg.token, 'jxs_mcp_env_999');
  assert.equal(envCfg.endpoint, 'https://staging.jxstudios.ca/api/mcp');
});

test('resolveSafeDawTargetPath blocks traversal, absolute paths, and backslash escapes', () => {
  const root = '/tmp/daw-root';
  const ok = resolveSafeDawTargetPath(root, 'Late Night R&B', 'loop_112bpm.wav');
  assert.equal(ok.targetPath, resolve('/tmp/daw-root/Late Night R&B/loop_112bpm.wav'));

  for (const bad of ['../secret.wav', '../../etc/passwd', '/etc/passwd', 'sub\\evil.wav', 'bad\x00.wav']) {
    assert.throws(() => resolveSafeDawTargetPath(root, 'Session1', bad));
  }
});

test('save_sound_to_daw and sync_session_pack drop watermarked stems and LICENSE_PROOF.json atomically', async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'jx-bridge-test-'));
  try {
    const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt mock-watermarked-wav');
    const sessionZip = buildSimpleZip([
      { name: 'Midnight-112/Rhodes_112_F#m.wav', data: wavBytes, compress: false },
      {
        name: 'Midnight-112/LICENSE_PROOF.json',
        data: Buffer.from(JSON.stringify({ receiptId: 'jxr_sp_1', royaltyFree: true })),
        compress: true,
      },
    ]);

    const outMessages = [];
    const dispatcher = createBridgeDispatcher(
      {
        token: 'jxs_mcp_bridge_token_1234567890abcdef',
        endpoint: 'https://jxstudios.ca/api/mcp',
        dawDir: tempRoot,
      },
      {
        writeStdout: (line) => outMessages.push(JSON.parse(line)),
        fetchImpl: async (url, init) => {
          if (url === 'https://jxstudios.ca/api/mcp') {
            const body = JSON.parse(init.body);
            if (body.method === 'tools/list') {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: { tools: [{ name: 'search_sounds' }] },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            if (body.params?.name === 'fetch_licensed_asset') {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    structuredContent: {
                      asset: {
                        assetId: 'paradiso-sound-kit:melody_loop:01',
                        storageKey: 'catalog/v2/paradiso-sound-kit/melody_loop/rhodes_112.wav',
                        format: 'wav',
                      },
                      downloadUrl: 'https://jxstudios.ca/api/assets/stream?st=mock',
                      licenseProof: { receiptId: 'jxr_123', verifyUrl: 'https://jxstudios.ca/api/license/verify?receipt=jxr_123' },
                      quotaRemaining: 99,
                    },
                  },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            if (body.params?.name === 'build_session_pack') {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    structuredContent: {
                      sessionName: 'Midnight-112',
                      stemCount: 1,
                      royaltyFree: true,
                      receiptId: 'jxr_sp_1',
                      verifyUrl: 'https://jxstudios.ca/api/license/verify?receipt=jxr_sp_1',
                      downloadUrl: 'https://jxstudios.ca/api/assets/session-pack?sp=mock',
                      quotaRemaining: 98,
                    },
                  },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
          }
          if (String(url).includes('/api/assets/stream')) {
            return new Response(wavBytes, { status: 200 });
          }
          if (String(url).includes('/api/assets/session-pack')) {
            return new Response(sessionZip, { status: 200 });
          }
          return new Response('Not found', { status: 404 });
        },
      },
    );

    await dispatcher.forwardMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepEqual(
      outMessages[0].result.tools.map((t) => t.name),
      ['search_sounds', 'save_sound_to_daw', 'sync_session_pack'],
    );

    await dispatcher.forwardMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'save_sound_to_daw',
        arguments: { assetId: 'paradiso-sound-kit:melody_loop:01', sessionName: 'Trap Session' },
      },
    });
    const savedPath = outMessages[1].result.structuredContent.savedPath;
    assert.equal(existsSync(savedPath), true);
    assert.deepEqual(readFileSync(savedPath), wavBytes);

    await dispatcher.forwardMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'sync_session_pack',
        arguments: { key: 'F#m', bpm: 112, sessionName: 'Midnight-112' },
      },
    });
    const syncOut = outMessages[2].result.structuredContent;
    assert.equal(syncOut.extractedFiles.length, 2);
    assert.equal(existsSync(join(tempRoot, 'Midnight-112', 'Rhodes_112_F#m.wav')), true);
    assert.equal(existsSync(join(tempRoot, 'Midnight-112', 'LICENSE_PROOF.json')), true);

    // Reject ZipSlip inside session ZIP (both 2-hop and 1-hop ../authorized_keys)
    const evilZip = buildSimpleZip([{ name: 'Session/../../etc/evil.wav', data: wavBytes }]);
    assert.throws(() => extractSessionZipToDir(evilZip, tempRoot, 'Session'), /Path traversal rejected/);

    const oneHopZip = buildSimpleZip([{ name: '../authorized_keys', data: wavBytes }]);
    assert.throws(() => extractSessionZipToDir(oneHopZip, tempRoot, 'Session'), /Path traversal rejected/);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
