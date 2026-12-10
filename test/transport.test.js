import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';
import { ExtrudeGeometry, Scene, Shape } from 'three';
import { createSceneRenderer } from '../client/scene.js';

function archBytes(halfWidth, includeAttributes = true) {
  const shape = new Shape();
  shape.moveTo(-halfWidth, 0);
  shape.lineTo(-halfWidth, 1);
  shape.absarc(0, 1, halfWidth, Math.PI, 0, true);
  shape.lineTo(halfWidth, 0);
  shape.lineTo(halfWidth - 0.2, 0);
  shape.lineTo(halfWidth - 0.2, 1);
  shape.absarc(0, 1, halfWidth - 0.2, 0, Math.PI, false);
  shape.lineTo(0.2 - halfWidth, 0);
  shape.closePath();
  const geometry = new ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: false });
  const { position, normal, uv } = geometry.attributes;
  const bytes = Buffer.alloc(16 + position.count * (includeAttributes ? 36 : 16));
  bytes.write('VRBM');
  bytes.writeUInt16LE(1, 4);
  bytes.writeUInt16LE(includeAttributes ? 3 : 0, 6);
  bytes.writeUInt32LE(position.count, 8);
  bytes.writeUInt32LE(position.count / 3, 12);
  let offset = 16;
  for (const attribute of includeAttributes ? [position, normal, uv] : [position]) {
    for (const value of attribute.array) {
      bytes.writeFloatLE(value, offset);
      offset += 4;
    }
  }
  for (let i = 0; i < position.count; i++, offset += 4) bytes.writeUInt32LE(i, offset);
  geometry.dispose();
  return bytes;
}

test('local HTTP transport correlates requests, authenticates and never replays', { timeout: 12000 }, async t => {
  const checkout = await mkdtemp(join(tmpdir(), 'vrbridge-test-'));
  const source = name => fileURLToPath(new URL('../' + name, import.meta.url));
  await Promise.all([
    ...['server', 'client', 'package.json', 'VERSION'].map(name => cp(source(name), join(checkout, name), { recursive: true })),
    symlink(source('node_modules'), join(checkout, 'node_modules'), 'dir'),
  ]);
  const transcriptPath = join(checkout, 'transcript.jsonl');
  const transcriptMessage = (role, text) => JSON.stringify({
    type: 'realtime_item', payload: { type: 'transcript_segment', role, text },
  });
  await writeFile(transcriptPath, transcriptMessage('user', 'Hello') + '\n');

  let processHandle;
  async function startBridge() {
    processHandle = spawn(process.execPath, ['server/index.js'], {
      cwd: checkout,
      env: {
        ...process.env, PORT: '0', VRBRIDGE_TIMEOUT_MS: '800', VRBRIDGE_MAX_REQUEST_BYTES: '256',
        VRBRIDGE_TRANSCRIPT_FILE: transcriptPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return new Promise((resolve, reject) => {
      let output = '';
      processHandle.stderr.on('data', chunk => { output += chunk; });
      processHandle.stdout.on('data', chunk => {
        const match = chunk.toString().match(/http:\/\/localhost:\d+/);
        if (match) resolve(match[0].replace('localhost', '127.0.0.1'));
      });
      processHandle.once('exit', code => reject(new Error(`Bridge exited (${code}): ${output}`)));
    });
  }
  async function stopBridge() {
    if (processHandle?.exitCode === null && processHandle.signalCode === null) {
      const exited = once(processHandle, 'exit');
      processHandle.kill();
      await exited;
    }
  }
  t.after(async () => {
    await stopBridge();
    await rm(checkout, { recursive: true, force: true });
  });
  let base = await startBridge();
  const post = body => fetch(base + '/execute', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const state = async () => (await fetch(base + '/state')).json();
  const call = async (operation, params = {}) => (await post({ operation, params })).json();
  const version = (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
  const page = await fetch(base + '/');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.ok((await page.text()).includes(`<span class="version">v${version}</span>`));
  const checkedAssets = [
    ['/', 'client/index.html', '<title>VRBridge test edit</title>'],
    ['/client.js', 'client/client.js', '// updated client'],
    ['/spatial-mark.js', 'client/spatial-mark.js', '// updated spatial mark module'],
    ['/style.css', 'client/style.css', '/* updated stylesheet */'],
  ];
  await Promise.all([
    writeFile(join(checkout, 'VERSION'), '999.0.0\n'),
    ...checkedAssets.map(async ([, file, text]) => {
      const path = join(checkout, file);
      const original = await readFile(path, 'utf8');
      await writeFile(path, file.endsWith('.html') ? original.replace('<title>VRBridge</title>', text) : text);
    }),
  ]);
  for (const [url, , text] of checkedAssets) {
    const asset = await fetch(base + url);
    assert.equal(asset.headers.get('cache-control'), 'no-store');
    const body = await asset.text();
    assert.ok(body.includes(text));
    if (url === '/') assert.ok(body.includes(`v${version}`));
  }
  assert.deepEqual(await state(), { connected: false });
  const woodPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhKQAAAAASUVORK5CYII=', 'base64',
  );
  const sourcePath = join(checkout, 'wood.png');
  await writeFile(sourcePath, woodPng);
  const uploaded = await post({ operation: 'texture.upload', params: { name: 'wood', path: sourcePath } });
  assert.equal(uploaded.status, 200);
  const { result: wood } = await uploaded.json();
  assert.deepEqual({ ...wood, id: undefined }, {
    id: undefined, name: 'wood', mimeType: 'image/png', width: 1, height: 1,
  });
  assert.equal((await post({ operation: 'texture.upload', params: { name: 'WOOD', path: sourcePath } })).status, 409);
  assert.equal((await post({ operation: 'texture.upload', params: { name: 'wrong', path: join(checkout, 'VERSION') } })).status, 400);
  await rm(sourcePath);
  assert.deepEqual((await (await post({ operation: 'texture.list' })).json()).result, [wood]);
  const asset = await fetch(base + '/assets/' + wood.id);
  assert.equal(asset.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), woodPng);
  assert.equal((await fetch(base + '/assets/' + wood.id, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  await t.test('raw arch upload, download, offline placement and isolated replacement', async t => {
    const uploadMesh = bytes => fetch(base + '/mesh/uploads', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
    });
    const arch = archBytes(1);
    const invalidIndex = Buffer.from(arch);
    invalidIndex.writeUInt32LE(999999, invalidIndex.length - 4);
    assert.equal((await uploadMesh(invalidIndex)).status, 400);
    assert.equal((await uploadMesh(Buffer.alloc(4 * 1024 * 1024))).status, 413);
    assert.equal((await fetch(base + '/mesh/uploads', {
      method: 'POST', headers: { Origin: 'https://other.example' },
    })).status, 403);
    assert.equal((await post({ operation: 'scene.create', params: { type: 'mesh' } })).status, 400);

    const [upload, duplicate, revision] = await Promise.all([uploadMesh(arch), uploadMesh(arch), uploadMesh(archBytes(1.5, false))]);
    assert.equal(upload.status, 200);
    assert.equal(duplicate.status, 200);
    assert.equal(revision.status, 200);
    const { result: original } = await upload.json();
    const { result: wider } = await revision.json();
    assert.deepEqual((await duplicate.json()).result, original);
    assert.notEqual(wider.meshId, original.meshId);
    assert.equal(original.hasNormals, true);
    assert.equal(original.hasUvs, true);
    assert.equal(wider.hasNormals, false);
    assert.equal(wider.hasUvs, false);
    assert.deepEqual((await (await post({ operation: 'mesh.list' })).json()).result,
      [original, wider].sort((a, b) => a.meshId.localeCompare(b.meshId)));
    const downloaded = await fetch(base + '/mesh/uploads/' + original.meshId);
    assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream');
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), arch);
    assert.equal((await fetch(base + '/mesh/uploads/' + original.meshId, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    })).status, 403);

    const nativeFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (url, options) => nativeFetch(new URL(url, base), options));
    const scene = new Scene();
    const render = createSceneRenderer(scene);
    const { result: first } = await call('scene.create', {
      type: 'mesh', meshId: original.meshId, name: 'Arch', material: { color: '#334455' },
      position: [1, 0, -3],
    });
    const { result: second } = await call('scene.create', { type: 'mesh', meshId: original.meshId });
    await render({ type: 'scene.snapshot', objects: [first, second] });
    assert.deepEqual(first.position, [1, 0, -3]);
    const [firstObject, secondObject] = scene.children;
    const shared = firstObject.geometry;
    assert.equal(secondObject.geometry, shared);
    let disposals = 0;
    shared.addEventListener('dispose', () => { disposals++; });

    const failed = await call('scene.update', { id: first.id, meshId: '0'.repeat(64), visible: false });
    assert.equal(failed.error.code, 'MESH_NOT_FOUND');
    assert.equal(firstObject.visible, true);
    assert.equal(firstObject.geometry, shared);
    const expected = { ...first, meshId: wider.meshId };
    assert.deepEqual((await call('scene.update', { id: first.id, meshId: wider.meshId })).result, expected);
    assert.deepEqual((await call('scene.get', { id: first.id })).result, expected);
    await render({ type: 'scene.upsert', object: expected });
    assert.equal(firstObject.geometry.hasAttribute('normal'), true);
    assert.equal(firstObject.geometry.hasAttribute('uv'), false);
    firstObject.geometry.computeBoundingBox();
    assert.equal(firstObject.geometry.boundingBox.max.x, 1.5);
    assert.equal(secondObject.geometry, shared);
    assert.equal(disposals, 0);
    await call('scene.delete', { id: second.id });
    await render({ type: 'scene.delete', id: second.id });
    assert.equal(disposals, 1);
  });
  const screenshot = await fetch(base + '/screenshot', { method: 'POST' });
  assert.equal(screenshot.status, 404);
  assert.equal((await screenshot.json()).error.code, 'NOT_FOUND');
  const pose = await fetch(base + '/pose');
  assert.equal(pose.status, 503);
  assert.deepEqual(await pose.json(), { pose: null, reason: 'disconnected' });
  const { result: [savedArch] } = await call('scene.list');
  assert.equal(savedArch.name, 'Arch');
  assert.equal((await call('scene.create', {
    type: 'box', position: { relativeTo: 'markedPosition', offset: [0, 0, 0] },
  })).error.code, 'DISCONNECTED');
  assert.equal((await post({ operation: 'test.echo' })).status, 404);
  assert.equal((await post({ operation: 'scene.create', params: { type: 'unknown' } })).status, 400);
  const discovery = await (await post({ operation: 'api.describe' })).json();
  assert.equal(discovery.success, true);
  assert.deepEqual(discovery.result.operations.map(operation => operation.name), [
    'api.describe', 'scene.create', 'scene.update', 'scene.get', 'scene.list', 'scene.delete', 'scene.clear',
    'player.getPose', 'player.getMarkedPosition', 'diagnostics.capture', 'diagnostics.captureStatus',
    'texture.upload', 'texture.list', 'mesh.list',
  ]);
  assert.equal((await post({ operation: 'test.echo', extra: true })).status, 400);
  assert.equal((await post({ operation: 'test.echo', params: { value: 'x'.repeat(256) } })).status, 413);
  assert.equal((await fetch(base + '/session')).status, 403);
  assert.equal((await fetch(base + '/state', { headers: { Origin: 'https://other.example' } })).status, 403);
  const bootstrap = viewerVersion => fetch(base + '/session', {
    headers: {
      'X-VRBridge-Client': '1',
      ...(viewerVersion ? { 'X-VRBridge-Version': viewerVersion } : {}),
    },
  });
  const getTranscript = (viewerVersion, headers = {}) => fetch(base + '/transcript', {
    headers: { 'X-VRBridge-Client': '1', 'X-VRBridge-Version': viewerVersion, ...headers },
  });
  assert.equal((await fetch(base + '/transcript')).status, 403);
  assert.equal((await getTranscript(version, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await getTranscript('999.0.0')).status, 409);
  const initialTranscript = await getTranscript(version);
  assert.equal(initialTranscript.headers.get('cache-control'), 'no-store');
  const hello = { role: 'user', text: 'Hello' };
  const reply = { role: 'assistant', text: 'Fresh reply' };
  assert.deepEqual(await initialTranscript.json(), { messages: [hello] });
  await writeFile(transcriptPath, [transcriptMessage('user', 'Hello'),
    transcriptMessage('assistant', 'Fresh reply'), transcriptMessage('user', 'Incomplete')].join('\n'));
  assert.deepEqual(await (await getTranscript(version)).json(), { messages: [hello, reply] });

  const stale = await bootstrap('999.0.0');
  assert.equal(stale.status, 409);
  const mismatch = await stale.json();
  assert.equal(mismatch.error.code, 'VERSION_MISMATCH');
  assert.equal(mismatch.serverVersion, version);
  assert.equal(mismatch.viewerVersion, '999.0.0');
  assert.equal((await bootstrap()).status, 409);
  const { token } = await (await bootstrap(version)).json();
  const liveUrl = base.replace('http', 'ws') + '/live';
  const mismatchedSocket = new WebSocket(liveUrl + '?version=999.0.0', token, { origin: base });
  assert.match((await once(mismatchedSocket, 'error'))[0].message, /409/);
  const wsUrl = liveUrl + '?version=' + version;
  const wrong = new WebSocket(wsUrl, 'wrong-token', { origin: base });
  assert.match((await once(wrong, 'error'))[0].message, /403/);
  const socket = new WebSocket(wsUrl, token, { origin: base });
  t.after(() => socket.terminate());
  const snapshot = JSON.parse((await once(socket, 'message'))[0]);
  assert.deepEqual(snapshot, { type: 'scene.snapshot', objects: [savedArch] });
  assert.deepEqual(await state(), { connected: true });
  const standby = new WebSocket(wsUrl, token, { origin: base });
  assert.match((await once(standby, 'error'))[0].message, /409/);

  const commands = [];
  let interrupt;
  let waitForInterrupt = false;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  socket.on('message', data => {
    const message = JSON.parse(data);
    if (message.operation === 'player.getMarkedPosition') {
      commands.push(message);
      if (commands.length === 2) {
        socket.send(JSON.stringify({ requestId: 'unmatched', success: true, result: 999 }));
        for (const [index, command] of [...commands.entries()].reverse()) {
          socket.send(JSON.stringify({
            requestId: command.requestId, success: true, result: { available: true, position: [index, 0, 0] },
          }));
        }
      } else if (commands.length > 2) {
        socket.send(JSON.stringify({
          requestId: message.requestId, success: true, result: { available: true, position: [5, 1, -6] },
        }));
      }
    }
    if (message.operation === 'player.getPose' && waitForInterrupt) interrupt();
    if (message.operation === 'diagnostics.capture') {
      socket.send(JSON.stringify({ requestId: message.requestId, success: true, result: {} }));
    }
  });

  assert.deepEqual((await (await post({ operation: 'api.describe' })).json()).result, discovery.result);
  const capture = async () => (await (await post({ operation: 'diagnostics.capture' })).json()).result;
  const status = async captureId => (await (await post({
    operation: 'diagnostics.captureStatus', params: { captureId },
  })).json()).result;
  const { captureId } = await capture();
  assert.deepEqual(await status(captureId), { captureId, status: 'pending' });
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhKQAAAAASUVORK5CYII=', 'base64',
  );
  const upload = (id, body, origin = base) => fetch(base + '/screenshot/' + id, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body,
  });
  assert.equal((await upload(captureId, png, 'http://other.example')).status, 403);
  assert.equal((await upload(captureId, png)).status, 201);
  const saved = await status(captureId);
  assert.equal(saved.status, 'ready');
  assert.ok(saved.path.startsWith(join(await realpath(checkout), 'screenshots', 'screenshot-')));
  assert.deepEqual(await readFile(saved.path), png);
  assert.equal((await upload(captureId, png)).status, 409);
  const badCapture = await capture();
  assert.equal((await upload(badCapture.captureId, Buffer.from('invalid'))).status, 400);
  assert.equal((await status(badCapture.captureId)).status, 'failed');
  const failedCapture = await capture();
  const report = await fetch(base + '/screenshot/' + failedCapture.captureId, {
    method: 'DELETE', headers: { Origin: base },
  });
  assert.equal(report.status, 200);
  assert.equal((await status(failedCapture.captureId)).status, 'failed');

  const echoed = await Promise.all([call('player.getMarkedPosition'), call('player.getMarkedPosition')]);
  assert.deepEqual(echoed.map(reply => reply.result.position), [[0, 0, 0], [1, 0, 0]]);
  assert.notEqual(echoed[0].requestId, echoed[1].requestId);

  const delta = new Promise(resolve => {
    function receive(data) {
      const message = JSON.parse(data);
      if (message.type !== 'scene.upsert') return;
      socket.off('message', receive);
      resolve(message);
    }
    socket.on('message', receive);
  });
  const { result: movedArch } = await call('scene.update', {
    id: savedArch.id, position: { relativeTo: 'markedPosition', offset: [0, 0.25, 0] },
  });
  assert.deepEqual(movedArch.position, [5, 1.25, -6]);
  assert.deepEqual(await delta, { type: 'scene.upsert', object: movedArch });

  const timeout = await post({ operation: 'player.getPose' });
  assert.equal(timeout.status, 504);
  assert.equal((await timeout.json()).error.code, 'TIMEOUT');

  waitForInterrupt = true;
  const pending = call('player.getPose');
  await interrupted;
  socket.close();
  assert.equal((await pending).error.code, 'INTERRUPTED');

  const reconnect = new WebSocket(wsUrl, token, { origin: base });
  t.after(() => reconnect.terminate());
  assert.deepEqual(JSON.parse((await once(reconnect, 'message'))[0]), {
    type: 'scene.snapshot', objects: [movedArch],
  });

  await stopBridge();
  await writeFile(join(checkout, 'VERSION'), version + '\n');
  base = await startBridge();
  assert.deepEqual(await state(), { connected: false });
  assert.deepEqual((await call('scene.get', { id: movedArch.id })).result, movedArch);
  assert.deepEqual((await call('scene.clear')).result, { removed: 1 });

  await stopBridge();
  base = await startBridge();
  assert.deepEqual((await call('scene.list')).result, []);
  const concurrent = await Promise.all([call('scene.create', { type: 'box' }), call('scene.create', { type: 'sphere' })]);
  assert.deepEqual(concurrent.map(({ result }) => result.id).sort(), ['object-3', 'object-4']);
  assert.equal((await call('scene.list')).result.length, 2);
});
