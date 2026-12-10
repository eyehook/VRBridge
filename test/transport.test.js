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
import { createRegistry } from '../client/operations.js';
import { registerScene } from '../client/scene.js';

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
  const processHandle = spawn(process.execPath, ['server/index.js'], {
    cwd: checkout,
    env: { ...process.env, PORT: '0', VRBRIDGE_TIMEOUT_MS: '800', VRBRIDGE_MAX_REQUEST_BYTES: '256' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      const exited = once(processHandle, 'exit');
      processHandle.kill();
      await exited;
    }
    await rm(checkout, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    processHandle.stderr.on('data', chunk => { output += chunk; });
    processHandle.stdout.on('data', chunk => {
      const match = chunk.toString().match(/http:\/\/localhost:\d+/);
      if (match) resolve(match[0].replace('localhost', '127.0.0.1'));
    });
    processHandle.once('exit', code => reject(new Error(`Bridge exited (${code}): ${output}`)));
  });
  const post = body => fetch(base + '/execute', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const state = async () => (await fetch(base + '/state')).json();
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
  await t.test('raw arch upload, download, marked placement and isolated replacement', async t => {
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
    const registry = createRegistry();
    registerScene(registry, scene, async () => ({}), { maxObjects: 5, maxScale: 20, maxDimension: 10 }, () => [1, 0, -3]);
    const call = (operation, params) => registry.dispatch({ requestId: 'mesh-test', operation, params });
    const { result: first } = await call('scene.create', {
      type: 'mesh', meshId: original.meshId, name: 'Arch', material: { color: '#334455' },
      position: { relativeTo: 'markedPosition', offset: [0, 0, 0] },
    });
    const { result: second } = await call('scene.create', { type: 'mesh', meshId: original.meshId });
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
    assert.equal(firstObject.geometry.hasAttribute('normal'), true);
    assert.equal(firstObject.geometry.hasAttribute('uv'), false);
    firstObject.geometry.computeBoundingBox();
    assert.equal(firstObject.geometry.boundingBox.max.x, 1.5);
    assert.equal(secondObject.geometry, shared);
    assert.equal(disposals, 0);
    await call('scene.delete', { id: second.id });
    assert.equal(disposals, 1);
  });
  const screenshot = await fetch(base + '/screenshot', { method: 'POST' });
  assert.equal(screenshot.status, 404);
  assert.equal((await screenshot.json()).error.code, 'NOT_FOUND');
  const pose = await fetch(base + '/pose');
  assert.equal(pose.status, 503);
  assert.deepEqual(await pose.json(), { pose: null, reason: 'disconnected' });
  assert.equal((await (await post({ operation: 'scene.list' })).json()).error.code, 'DISCONNECTED');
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
  await once(socket, 'open');
  assert.deepEqual(await state(), { connected: true });
  const standby = new WebSocket(wsUrl, token, { origin: base });
  assert.match((await once(standby, 'error'))[0].message, /409/);

  const commands = [];
  let interrupt;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  socket.on('message', data => {
    const message = JSON.parse(data);
    if (message.operation === 'scene.get') {
      commands.push(message);
      if (commands.length === 2) {
        socket.send(JSON.stringify({ requestId: 'unmatched', success: true, result: 999 }));
        for (const command of commands.toReversed()) {
          socket.send(JSON.stringify({ requestId: command.requestId, success: true, result: command.params.id }));
        }
      }
    }
    if (message.operation === 'scene.clear') interrupt();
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

  const echoed = await Promise.all(['object-1', 'object-2'].map(async id =>
    (await post({ operation: 'scene.get', params: { id } })).json()));
  assert.deepEqual(echoed.map(result => result.result), ['object-1', 'object-2']);
  assert.notEqual(echoed[0].requestId, echoed[1].requestId);
  const timeout = await post({ operation: 'scene.list' });
  assert.equal(timeout.status, 504);
  assert.equal((await timeout.json()).error.code, 'TIMEOUT');

  const pending = post({ operation: 'scene.clear' });
  await interrupted;
  socket.close();
  assert.equal((await (await pending).json()).error.code, 'INTERRUPTED');
  const reconnect = new WebSocket(wsUrl, token, { origin: base });
  t.after(() => reconnect.terminate());
  const replay = [];
  reconnect.on('message', data => {
    const msg = JSON.parse(data);
    if (msg.operation) replay.push(msg.operation);
  });
  await once(reconnect, 'open');
  assert.deepEqual(await state(), { connected: true });
  assert.deepEqual(replay, []);
});
