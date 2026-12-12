import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import WebSocket from 'ws';
import { DoubleSide, ExtrudeGeometry, FrontSide, Object3D, Quaternion, Scene, Shape, Vector3 } from 'three';
import { instanceBytes, unpackInstances } from '../client/instance-format.js';
import { createRegistry } from '../client/operations.js';
import { createParentTracking } from '../client/tracking.js';
import { createSceneRenderer } from '../client/scene.js';
import { particleStatsOperation } from '../client/particle-schema.js';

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
    ...['server', 'client', 'vendor', 'package.json', 'VERSION'].map(name => cp(source(name), join(checkout, name), { recursive: true })),
    symlink(source('node_modules'), join(checkout, 'node_modules'), 'dir'),
  ]);
  const transcriptPath = join(checkout, 'transcript.jsonl');
  const transcriptMessage = (role, text) => JSON.stringify({
    type: 'realtime_item', payload: { type: 'transcript_segment', role, text },
  });
  await writeFile(transcriptPath, transcriptMessage('user', 'Hello') + '\n');

  let processHandle;
  async function startBridge(maxRequestBytes = 256) {
    processHandle = spawn(process.execPath, ['server/index.js'], {
      cwd: checkout,
      env: {
        ...process.env, PORT: '0', VRBRIDGE_TIMEOUT_MS: '800', VRBRIDGE_MAX_REQUEST_BYTES: String(maxRequestBytes),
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
  const viewerHTML = await page.text();
  assert.ok(viewerHTML.includes(`<span class="version">v${version}</span>`));
  const { version: threeVersion } = JSON.parse(await readFile(source('node_modules/three/package.json'), 'utf8'));
  const threePath = `/vendor/three/${threeVersion}`;
  assert.ok(viewerHTML.includes(`"three":"${threePath}/three.module.js"`));
  assert.ok(viewerHTML.includes(`"three/addons/geometries/":"${threePath}/geometries/"`));
  const vendorCache = 'public, max-age=31536000, immutable';
  for (const name of ['three.module', 'three.core']) {
    const module = await fetch(`${base}${threePath}/${name}.js`);
    assert.equal(module.status, 200);
    assert.equal(module.headers.get('cache-control'), vendorCache);
    const source = await module.text();
    if (name === 'three.module') assert.ok(source.includes("'./three.core.js'"));
  }
  for (const path of ['/admin-settings.js', '/settings.js', '/ground.js', '/sky.js',
    '/vendor/tactile/core.js', '/vendor/tactile/layout.js', '/vendor/tactile/xr.js']) {
    const module = await fetch(base + path);
    assert.equal(module.status, 200, path);
    assert.match(module.headers.get('content-type'), /javascript/);
    await module.text();
  }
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
    'api.describe', 'group.create', 'group.get', 'parent.add', 'parent.remove', 'parent.update', 'group.ungroup', 'group.delete',
    'scatter.create', 'scatter.update', 'scatter.get', 'instances.create', 'instances.add', 'instances.update', 'instances.remove', 'instances.get',
    'scene.create', 'scene.update', 'scene.get', 'scene.list', 'scene.delete', 'scene.getFloor', 'scene.setFloor', 'scene.getSky', 'scene.setSky', 'scene.clear',
    'terrain.get', 'terrain.set', 'terrain.getHeight',
    'animation.create', 'animation.update', 'animation.get', 'animation.list', 'animation.delete',
    'animation.play', 'animation.resume', 'animation.pause', 'animation.seek', 'scene.getTransform',
    'particles.play', 'particles.resume', 'particles.pause', 'particles.reset', 'particles.stats',
    'volume.create', 'volume.update', 'volume.get', 'volume.list', 'volume.delete',
    'trigger.create', 'trigger.update', 'trigger.get', 'trigger.list', 'trigger.delete',
    'trigger.invoke', 'trigger.rearm', 'trigger.inspect', 'action.execute',
    'player.getPose', 'player.getMarkedPosition', 'player.getParentFrames', 'input.getMode', 'input.setMode', 'diagnostics.capture', 'diagnostics.captureStatus',
    'texture.upload', 'texture.list', 'mesh.list', 'terrain.upload', 'terrain.list',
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
  assert.deepEqual(snapshot.objects, [savedArch]);
  assert.equal(snapshot.type, 'scene.snapshot');
  assert.deepEqual(await state(), { connected: true });
  const standby = new WebSocket(wsUrl, token, { origin: base });
  assert.match((await once(standby, 'error'))[0].message, /409/);

  let inputMode = 'default';
  const commands = [];
  let interrupt;
  let waitForInterrupt = false;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  socket.on('message', data => {
    const message = JSON.parse(data);
    if (message.operation === 'input.setMode' || message.operation === 'input.getMode') {
      if (message.operation === 'input.setMode') inputMode = message.params.mode;
      socket.send(JSON.stringify({
        requestId: message.requestId, success: true, result: { mode: inputMode },
      }));
    }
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

  assert.deepEqual((await call('input.getMode')).result, { mode: 'default' });
  assert.deepEqual((await call('input.setMode', { mode: 'admin' })).result, { mode: 'admin' });
  assert.deepEqual((await call('input.getMode')).result, { mode: 'admin' });
  assert.equal((await call('input.setMode', { mode: 'other' })).error.code, 'INVALID_PARAMETERS');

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

  const track = await call('animation.create', {
    targetId: movedArch.id, property: 'position', loop: 'repeat',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 20, value: [0, 1, 0] }],
  });
  assert.equal(track.success, true, JSON.stringify(track.error));
  const animationId = track.result.id;
  assert.equal((await call('animation.seek', { id: animationId, time: 5 })).result[0].playback.time, 5);
  assert.equal((await call('animation.play', { id: animationId })).result[0].playback.status, 'playing');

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
  const liveSnapshot = JSON.parse((await once(reconnect, 'message'))[0]);
  assert.deepEqual(liveSnapshot.objects, [movedArch]);
  assert.equal(liveSnapshot.animations[0].id, animationId);
  assert.equal(liveSnapshot.animations[0].playback.status, 'playing');
  assert.ok((await call('animation.get', { id: animationId })).result.playback.time > 5);

  await stopBridge();
  await writeFile(join(checkout, 'VERSION'), version + '\n');
  base = await startBridge();
  assert.deepEqual(await state(), { connected: false });
  assert.deepEqual((await call('scene.get', { id: movedArch.id })).result, movedArch);
  const { playback: restarted } = (await call('animation.get', { id: animationId })).result;
  assert.equal(restarted.status, 'playing');
  assert.equal(restarted.direction, 1);
  assert.ok(restarted.time < 5);
  assert.equal((await call('animation.delete', { id: animationId })).result.deleted, true);
  const manifest = JSON.parse(await readFile(join(checkout, 'scene-data', 'scene.json'), 'utf8'));
  assert.equal(manifest.animations, undefined);
  assert.deepEqual((await call('scene.clear')).result, { removed: 1 });

  await stopBridge();
  base = await startBridge();
  assert.deepEqual((await call('scene.list')).result, []);
  const concurrent = await Promise.all([call('scene.create', { type: 'box' }), call('scene.create', { type: 'sphere' })]);
  assert.deepEqual(concurrent.map(({ result }) => result.id).sort(), ['object-3', 'object-4']);
  assert.equal((await call('scene.list')).result.length, 2);

  await t.test('instance batches share assets, synchronize incrementally and restore at scale', async () => {
    const uploaded = await fetch(base + '/mesh/uploads', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: archBytes(0.5),
    });
    const { result: { meshId } } = await uploaded.json();
    const { result: ordinary } = await call('scene.create', { type: 'mesh', meshId });
    const { result: chairs } = await call('instances.create', { name: 'Chairs', meshId, instances: [{}] });
    const id = chairs.id;
    const wsEndpoint = () => base.replace('http:', 'ws:') + '/live?version=' + version;
    async function connect() {
      const { token } = await (await bootstrap(version)).json();
      const socket = new WebSocket(wsEndpoint(), token, { origin: base });
      const queued = [];
      let receive;
      socket.on('message', (data, binary) => {
        const frame = binary ? data : JSON.parse(data);
        if (receive) {
          const resolve = receive;
          receive = undefined;
          resolve(frame);
        } else queued.push(frame);
      });
      t.after(() => socket.terminate());
      return {
        next: async () => queued.length ? queued.shift() : new Promise(resolve => { receive = resolve; }),
        async close() {
          const done = once(socket, 'close');
          socket.close();
          await done;
        },
      };
    }

    const previousFetch = globalThis.fetch;
    const rendered = new Scene();
    const render = createSceneRenderer(rendered);
    globalThis.fetch = (url, options) => previousFetch(new URL(url, base), options);
    try {
      let viewer = await connect();
      await render(await viewer.next());
      const bulk = (body, headers = {}) => fetch(base + `/instances/${id}/transforms`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body,
      });
      function packed(count, row, step = 1, start = 0) {
        const bytes = Buffer.alloc(count * 40);
        for (let i = 0; i < count; i++) {
          bytes.writeFloatLE(start + i * step, i * 40);
          bytes.writeFloatLE(row, i * 40 + 8);
          for (const offset of [24, 28, 32, 36]) bytes.writeFloatLE(1, i * 40 + offset);
        }
        return bytes;
      }
      async function renderDelta(count) {
        const message = await viewer.next();
        assert.equal(message.type, 'scene.instances');
        assert.equal(message.id, id);
        assert.equal(message.binaryBytes, count * instanceBytes);
        const bytes = await viewer.next();
        assert.equal(bytes.length, count * instanceBytes);
        await render({ ...message, instances: bytes });
        return bytes;
      }

      await renderDelta(1);
      assert.equal((await bulk(packed(1, 0), { Origin: base })).status, 403);
      assert.equal((await bulk(Buffer.alloc(41))).status, 400);
      const corrupt = packed(2, 0);
      corrupt.writeFloatLE(NaN, 40);
      assert.equal((await bulk(corrupt)).status, 400);
      assert.deepEqual((await (await bulk(packed(9, 0, 1, 1))).json()).result,
        { id, instanceCount: 10, firstId: 2, lastId: 10 });
      await renderDelta(9);
      assert.deepEqual((await call('instances.add', { id, instances: [{ position: [0, 0, -2] }, { position: [1, 0, -2] }] })).result,
        { id, instanceCount: 12, firstId: 11, lastId: 12 });
      await renderDelta(2);
      assert.deepEqual((await (await bulk(packed(6, -2, 1, 2))).json()).result,
        { id, instanceCount: 18, firstId: 13, lastId: 18 });
      await renderDelta(6);
      const collectionMesh = rendered.children.find(child => child.isInstancedMesh);
      const regularMesh = rendered.children.find(child => child.geometry === collectionMesh.geometry && !child.isInstancedMesh);
      assert.ok(regularMesh);
      assert.equal(collectionMesh.count, 18);
      assert.deepEqual((await call('instances.get', { id, offset: 10, limit: 1 })).result.instances[0].position, [0, 0, -2]);
      assert.equal((await call('instances.update', { id, instances: [{ id: 3, rotation: [0, 1, 0, 0] }] })).success, true);
      assert.deepEqual([...unpackInstances(await renderDelta(1))][0][1].rotation, [0, 1, 0, 0]);
      assert.equal(rendered.children.includes(collectionMesh), true);
      assert.equal((await call('instances.remove', { id, instanceIds: [3, 15, 16, 17, 18] })).result.instanceCount, 13);
      await render(await viewer.next());
      assert.equal(collectionMesh.count, 13);
      assert.equal((await call('instances.get', { id, instanceIds: [3] })).error.code, 'INSTANCE_NOT_FOUND');
      const sceneDir = join(checkout, 'scene-data');
      const instancesDir = join(sceneDir, 'instances');
      const beforeMove = await readdir(instancesDir);
      const position = [0, 0, -2];
      assert.equal((await call('scene.update', { id, position })).success, true);
      const moved = await viewer.next();
      assert.equal(moved.binaryBytes, undefined);
      await render(moved);
      assert.deepEqual(collectionMesh.position.toArray(), position);
      assert.deepEqual(await readdir(instancesDir), beforeMove);

      assert.equal((await bulk(packed(100000, 0))).status, 409);
      assert.deepEqual((await (await bulk(packed(99987, 1, 0.01))).json()).result,
        { id, instanceCount: 100000, firstId: 19, lastId: 100005 });
      await renderDelta(99987);
      const largeMesh = rendered.children.find(child => child.isInstancedMesh);
      assert.equal(largeMesh.count, 100000);
      assert.equal(largeMesh.geometry, regularMesh.geometry);
      assert.equal(largeMesh.material, collectionMesh.material);
      const bufferVersion = largeMesh.instanceMatrix.version;
      const collectionTrack = await call('animation.create', {
        targetId: id, property: 'position',
        keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 1, 0] }],
      });
      assert.equal(collectionTrack.success, true, JSON.stringify(collectionTrack.error));
      const definition = await viewer.next();
      assert.equal(definition.type, 'scene.animations');
      assert.equal(definition.binaryBytes, undefined);
      await render(definition);
      assert.equal((await call('animation.seek', { id: collectionTrack.result.id, time: 1 })).success, true);
      await render(await viewer.next());
      assert.deepEqual(largeMesh.position.toArray(), [0, 1, -2]);
      assert.equal(largeMesh.instanceMatrix.version, bufferVersion);
      const manifest = await readFile(join(sceneDir, 'scene.json'), 'utf8');
      assert.ok(manifest.length < 2000);
      assert.equal((await readdir(instancesDir)).length, 1);
      const asset = JSON.parse(manifest).instanceAssets[id].file;
      assert.equal((await readFile(join(instancesDir, asset))).length, 4400000);
      assert.deepEqual(Object.keys((await call('instances.get', { id })).result), ['collection']);
      assert.equal((await call('scene.list')).result.find(object => object.id === id).instanceCount, 100000);

      await viewer.close();
      await stopBridge();
      const oldUploads = join(checkout, 'uploads');
      await rename(join(sceneDir, 'textures'), oldUploads);
      await rename(join(sceneDir, 'meshes'), join(oldUploads, 'meshes'));
      await rename(join(instancesDir, asset), join(sceneDir, asset));
      base = await startBridge();
      assert.deepEqual((await call('texture.list')).result, [wood]);
      assert.deepEqual(Buffer.from(await (await fetch(base + '/assets/' + wood.id)).arrayBuffer()), woodPng);
      assert.equal((await call('mesh.list')).result.length, 3);
      assert.deepEqual(Buffer.from(await (await fetch(base + '/mesh/uploads/' + meshId)).arrayBuffer()), archBytes(0.5));
      assert.deepEqual(await readdir(instancesDir), [asset]);
      await assert.rejects(readFile(join(sceneDir, asset)), { code: 'ENOENT' });
      await assert.rejects(readFile(join(oldUploads, wood.id, 'image')), { code: 'ENOENT' });
      await assert.rejects(readFile(join(oldUploads, 'meshes', meshId, 'mesh.bin')), { code: 'ENOENT' });
      viewer = await connect();
      await render(await viewer.next());
      await renderDelta(100000);
      const restoredCollection = rendered.children.find(child => child.isInstancedMesh);
      assert.equal(restoredCollection.count, 100000);
      assert.deepEqual(restoredCollection.position.toArray(), position);
      assert.equal((await call('instances.get', { id, instanceIds: [100005] })).result.instances[0].id, 100005);
      assert.equal((await call('scene.delete', { id })).success, true);
      await render(await viewer.next());
      assert.equal(rendered.children.some(child => child.isInstancedMesh), false);
      assert.equal(rendered.children.includes(regularMesh), true);
      assert.equal((await call('scene.get', { id: ordinary.id })).result.meshId, meshId);
      assert.deepEqual(await readdir(instancesDir), []);
      await viewer.close();
      await stopBridge();
      await rename(sceneDir, join(checkout, 'scene-backup'));
      base = await startBridge();
      for (const operation of ['scene.list', 'mesh.list', 'texture.list']) {
        assert.deepEqual((await call(operation)).result, []);
      }
      assert.deepEqual(await readFile(saved.path), png);
      await stopBridge();
      await rename(join(checkout, 'scene-backup'), sceneDir);
      base = await startBridge();
      assert.equal((await call('scene.get', { id: ordinary.id })).result.meshId, meshId);
      assert.deepEqual((await call('texture.list')).result, [wood]);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  await t.test('procedural scatter persists a recipe and streams reproducible binary transforms', async () => {
    const meshId = (await call('mesh.list')).result[0].meshId;
    const recipe = { seed: 42, area: [20, 20], density: 25, uniformScale: [0.7, 1.3] };
    assert.equal((await call('scatter.create', { meshId, recipe: { ...recipe, density: 1000 } })).error.code,
      'INSTANCE_LIMIT');
    const { result: patch } = await call('scatter.create', { meshId, recipe, material: { doubleSided: true } });
    assert.equal(patch.instanceCount, 10000);
    assert.equal(patch.generator, 'scatter.v1');
    const id = patch.id;
    const dir = join(checkout, 'scene-data');
    const manifest = JSON.parse(await readFile(join(dir, 'scene.json'), 'utf8'));
    assert.deepEqual(manifest.scatterRecipes[id], recipe);
    assert.equal(Object.hasOwn(manifest.instanceAssets, id), false);
    assert.ok(JSON.stringify(manifest).length < 2000);
    assert.deepEqual(await readdir(join(dir, 'instances')), []);
    const sample = async () => (await call('instances.get', { id, limit: 4 })).result.instances;
    const original = await sample();
    for (const { position: [x, y, z], scale } of original) {
      assert.equal(y, 0);
      assert.ok(Math.abs(x) <= 10 && Math.abs(z) <= 10);
      assert.ok(scale[0] >= 0.7 && scale[0] <= 1.3 && scale.every(value => value === scale[0]));
    }
    assert.equal((await call('instances.remove', { id, instanceIds: [1] })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scatter.update', { id, recipe: { ...recipe, uniformScale: [1.3, 0.7] } })).error.code,
      'INVALID_PARAMETERS');

    await stopBridge();
    base = await startBridge();
    assert.deepEqual(await sample(), original);
    assert.deepEqual((await call('scatter.get', { id })).result, { collection: patch, recipe });
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const frames = [];
    socket.on('message', (data, binary) => frames.push(binary ? data : JSON.parse(data)));
    await once(socket, 'open');
    while (frames.length < 3) await once(socket, 'message');
    assert.equal(frames[0].type, 'scene.snapshot');
    assert.equal(frames[1].id, id);
    assert.equal(frames[2].byteLength, 440000);
    const packedFirst = unpackInstances(frames[2]).next().value;
    const { id: firstId, ...firstTransform } = original[0];
    assert.deepEqual(packedFirst, [firstId, firstTransform]);

    const nextRecipe = { ...recipe, seed: 43, density: 0.01, rotationRanges: [[0, 0], [90, 90], [0, 0]] };
    assert.equal((await call('scatter.update', { id, recipe: nextRecipe })).result.instanceCount, 4);
    while (frames.length < 5) await once(socket, 'message');
    assert.equal(frames[3].resetInstances, true);
    assert.equal(frames[4].byteLength, 4 * instanceBytes);
    assert.notDeepEqual(await sample(), original);
    const rendered = new Scene();
    const render = createSceneRenderer(rendered);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => previousFetch(new URL(url, base), options);
    try {
      await render(frames[0]);
      await render({ ...frames[1], instances: frames[2] });
      const mesh = rendered.children.find(child => child.isInstancedMesh);
      assert.equal(mesh.count, 10000);
      assert.equal(mesh.material.side, DoubleSide);
      const geometry = mesh.geometry;
      await render({ ...frames[3], instances: frames[4] });
      assert.equal(mesh.count, 4);
      assert.equal((await call('scatter.update', { id, recipe: { ...recipe, density: 0 } })).result.instanceCount, 0);
      while (frames.length < 6) await once(socket, 'message');
      await render(frames[5]);
      assert.equal(mesh.count, 0);
      assert.equal((await call('scene.update', { id, material: { doubleSided: false } })).success, true);
      while (frames.length < 7) await once(socket, 'message');
      await render(frames[6]);
      assert.equal(mesh.material.side, FrontSide);
      assert.equal(mesh.geometry, geometry);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  await t.test('native geometry addons are served and shape parameters survive restart', async () => {
    for (const name of ['RoundedBoxGeometry', 'TeapotGeometry']) {
      const module = await fetch(`${base}${threePath}/geometries/${name}.js`);
      assert.equal(module.status, 200);
      assert.equal(module.headers.get('cache-control'), vendorCache);
      assert.match(await module.text(), new RegExp('export.*' + name));
    }
    const { result: box } = await call('scene.create', { type: 'roundedBox', geometry: { segments: 2 } });
    assert.equal(box.geometry.segments, 2);
    await stopBridge();
    base = await startBridge();
    assert.deepEqual((await call('scene.get', { id: box.id })).result, box);
  });

  await t.test('group bounds, instance assets, animation targets and hierarchy survive restart', async () => {
    const meshId = (await call('mesh.list')).result[0].meshId;
    const { result: collection } = await call('instances.create', {
      meshId, position: [5, 0, 0], instances: [{ position: [2, 0, 0] }],
    });
    const groupParams = { label: 'Assembly', scale: 2, children: [collection.id] };
    const { result: group } = await call('group.create', groupParams);
    assert.equal(group.position[0], 7);
    const created = await call('animation.create', {
      targetId: 'Assembly', property: 'position', loop: 'repeat',
      path: { interpolation: 'catmull-rom', closed: false, points: [[7, 0, 0], [8, 0, -1], [9, 0, -4]] },
      motion: { mode: 'constant-speed', speed: 2 },
    });
    assert.equal(created.success, true, JSON.stringify(created.error));
    const track = created.result;
    assert.equal(track.targetId, group.id);
    assert.equal(track.playback.status, 'paused');
    assert.equal((await fetch(base + '/path-animation.js')).status, 200);
    await call('animation.seek', { id: track.id, time: 1 });
    assert.equal(group.scale, 2);
    const { result: scaleTrack } = await call('animation.create', {
      targetId: group.id, property: 'scale', keyframes: [{ time: 0, value: 1 }, { time: 2, value: 3 }],
    });
    assert.equal(scaleTrack.keyframes[1].value, 3);
    const invalidScale = await call('animation.update', {
      id: scaleTrack.id, keyframes: [{ time: 0, value: [1, 1, 1] }, { time: 2, value: [3, 3, 3] }],
    });
    assert.equal(invalidScale.error.code, 'INVALID_PARAMETERS');
    const { result: instances } = await call('instances.get', { id: collection.id, limit: 1 });
    await stopBridge();
    base = await startBridge();
    assert.deepEqual((await call('group.get', { group: 'Assembly' })).result, { group, children: [collection.id] });
    assert.deepEqual((await call('instances.get', { id: collection.id, limit: 1 })).result, instances);
    const { result: [restoredPath, restoredScale] } = await call('animation.list', { targetId: 'Assembly' });
    assert.deepEqual(restoredScale, scaleTrack);
    assert.equal(restoredPath.playback.status, 'playing');
    assert.deepEqual({ ...restoredPath, playback: track.playback }, track);
    await call('animation.pause', { id: track.id });
    await call('animation.seek', { id: track.id, time: 0 });
    await call('animation.seek', { id: scaleTrack.id, time: 1 });
    const { result: transform } = await call('scene.getTransform', { id: group.id });
    assert.equal(transform.authored.scale, 2);
    assert.equal(transform.evaluated.scale, 4);
    await call('animation.seek', { id: scaleTrack.id, time: 0 });
    const before = (await call('scene.getTransform', { id: collection.id })).result.world.evaluated.position;
    assert.equal((await call('group.ungroup', { group: 'Assembly' })).success, true);
    assert.equal((await call('scene.get', { id: collection.id })).result.parent, undefined);
    assert.deepEqual((await call('scene.getTransform', { id: collection.id })).result.world.evaluated.position, before);
  });
  await t.test('tracked parent relationships survive restart without stored tracking state', async () => {
    await call('scene.clear');
    const parent = { kind: 'reference', reference: 'rightController', orientationInheritance: 'yaw' };
    const { result: group } = await call('group.create', { label: 'Grip mount', parent, position: [0, 0, -1] });
    const { result: child } = await call('scene.create', {
      type: 'box', parent: { kind: 'group', id: group.id, orientationInheritance: 'none' }, position: [0, 1, 0],
    });
    assert.equal((await fetch(base + '/parenting.js')).status, 200);
    await stopBridge();
    base = await startBridge();
    assert.deepEqual((await call('scene.get', { id: child.id })).result, child);
    assert.deepEqual((await call('group.get', { group: group.id })).result, { group, children: [child.id] });
    const { result: offline } = await call('scene.getTransform', { id: child.id });
    assert.equal(offline.world, null);
    assert.equal(offline.tracking.status, 'unavailable');

    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const registry = createRegistry();
    const rendered = new Scene();
    const rig = new Object3D();
    const camera = new Object3D();
    const tracking = createParentTracking(registry, rig, camera, () => render.parentFrameSnapshot());
    const render = createSceneRenderer(rendered, tracking.frames);
    const snapshot = JSON.parse((await once(socket, 'message'))[0]);
    await render(snapshot);
    render.tick();

    const mesh = rendered.getObjectByProperty('isMesh', true);
    assert.equal(mesh.parent.visible, false);
    const gripSpace = {};
    tracking.update({
      session: { inputSources: [{ handedness: 'right', gripSpace }] },
      getPose: () => ({ transform: { position: new Vector3(3, 2, 1), orientation: new Quaternion() } }),
    }, {}, null);
    render.tick();
    socket.on('message', async data => {
      const request = JSON.parse(data);
      if (request.requestId) socket.send(JSON.stringify(await registry.dispatch(request)));
    });
    const { result: online } = await call('scene.getTransform', { id: child.id });
    assert.equal(online.tracking.status, 'current');
    assert.equal(mesh.parent.visible, true);
    assert.deepEqual(online.world.evaluated.position, [3, 3, 0]);
    assert.deepEqual(mesh.getWorldPosition(new Vector3()).toArray(), [3, 3, 0]);

    const manifest = JSON.parse(await readFile(join(checkout, 'scene-data', 'scene.json'), 'utf8'));
    assert.equal(manifest.format, 5);
    assert.deepEqual(manifest.objects.find(object => object.id === group.id), group);
    assert.deepEqual(manifest.objects.find(object => object.id === child.id), child);
  });

  await t.test('particle emitters are discoverable, validated, synchronized, and restored without playback', async () => {
    await call('scene.clear');
    const discovered = (await call('api.describe')).result.operations.map(operation => operation.name);
    for (const operation of ['particles.pause', 'particles.play', 'particles.resume', 'particles.reset', 'particles.stats']) {
      assert.ok(discovered.includes(operation));
    }
    assert.equal((await call('scene.create', { type: 'particleEmitter', particles: { direction: [0, 0, 0] } }))
      .error.code, 'INVALID_PARAMETERS');
    const parent = { kind: 'reference', reference: 'player', orientationInheritance: 'none' };
    const { result: emitter } = await call('scene.create', {
      type: 'particleEmitter', name: 'Snow', parent, particles: { simulationSpace: 'world', prewarm: true },
    });
    const { result: disabled } = await call('scene.create', {
      type: 'particleEmitter', particles: { enabled: false, prewarm: true },
    });
    const changed = await call('scene.update', { id: emitter.id, particles: { emissionRate: 15 } });
    assert.equal(changed.result.particles.emissionRate, 15);
    assert.equal(changed.result.particles.prewarm, true);
    assert.equal((await call('particles.pause', { id: emitter.id })).result.paused, true);
    assert.equal((await call('particles.reset', { id: emitter.id })).result.paused, true);
    await stopBridge();
    base = await startBridge();
    assert.equal((await call('particles.stats', { id: emitter.id })).error.code, 'DISCONNECTED');
    assert.deepEqual((await call('scene.get', { id: emitter.id })).result, changed.result);
    assert.deepEqual((await call('scene.get', { id: disabled.id })).result, disabled);
    assert.equal((await fetch(base + '/particle-renderer.js')).status, 200);

    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const frame = new Object3D();
    const tracker = createParentTracking(createRegistry(), frame, frame, () => ({}));
    tracker.update();
    const render = createSceneRenderer(new Scene(), tracker.frames);
    const snapshot = JSON.parse((await once(socket, 'message'))[0]);
    assert.equal(snapshot.particlePlayback, undefined);
    await render(snapshot);
    render.tick(0);
    const registry = createRegistry();
    registry.registerDefinition(particleStatsOperation, ({ id }) => render.particleStats(id));
    let sceneQueue = Promise.resolve();
    socket.on('message', data => {
      const message = JSON.parse(data);
      sceneQueue = sceneQueue.then(async () => {
        if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
        else await render(message);
      });
    });
    const { result: stats } = await call('particles.stats', { id: emitter.id });
    assert.equal(stats.paused, false);
    assert.equal(stats.submittedSlots, 30);
    assert.equal(stats.simulationSpace, 'world');
    assert.equal((await call('particles.stats', { id: disabled.id })).result.submittedSlots, 0);
    await call('particles.pause', { id: emitter.id });
    assert.equal((await call('particles.stats', { id: emitter.id })).result.paused, true);
    await call('particles.reset', { id: emitter.id });
    assert.equal((await call('particles.stats', { id: emitter.id })).result.submittedSlots, 0);
    assert.equal((await call('particles.resume', { id: emitter.id })).result.paused, false);
  });

  await t.test('floor and sky reach connected viewers and persist until reset', async () => {
    assert.deepEqual((await call('scene.getFloor')).result, { floor: null });
    assert.equal((await call('scene.setFloor', { floor: { textureId: wood.id, tileSize: 0 } })).error.code,
      'INVALID_PARAMETERS');
    assert.equal((await call('scene.setFloor', { floor: { textureId: 'f'.repeat(64), tileSize: 2 } })).error.code,
      'TEXTURE_NOT_FOUND');
    assert.deepEqual((await call('scene.setFloor', { floor: { color: '#AABBCC' } })).result,
      { floor: { color: '#aabbcc' } });
    assert.deepEqual((await call('scene.getSky')).result, { sky: null });
    assert.equal((await call('scene.setSky', { sky: { horizon: '#aabbcc' } })).error.code, 'INVALID_PARAMETERS');
    const sky = { horizon: '#cad5de', overhead: '#18366f' };
    assert.deepEqual((await call('scene.setSky', { sky: { ...sky, horizon: '#CAD5DE' } })).result, { sky });
    assert.equal((await call('scene.setSky', { sky: { textureId: wood.id } })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scene.setSky', { sky: { textureId: 'f'.repeat(64) } })).error.code, 'TEXTURE_NOT_FOUND');
    const panoramaPath = join(checkout, 'panorama.png');
    await writeFile(panoramaPath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==', 'base64',
    ));
    const uploaded = await call('texture.upload', { name: 'panorama', path: panoramaPath });
    assert.equal(uploaded.success, true);
    const panorama = { textureId: uploaded.result.id, yaw: 90 };
    assert.deepEqual((await call('scene.setSky', { sky: panorama })).result, { sky: panorama });
    const floor = { textureId: wood.id, tileSize: 2.5 };
    assert.deepEqual((await call('scene.setFloor', { floor })).result, { floor });
    await call('scene.clear');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('scene.getFloor')).result, { floor });

    const { token } = await (await bootstrap(version)).json();
    const viewer = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const snapshot = JSON.parse((await once(viewer, 'message'))[0]);
      assert.deepEqual(snapshot.floor, floor);
      assert.deepEqual(snapshot.sky, panorama);
      assert.deepEqual((await call('scene.getSky')).result, { sky: panorama });
      const updated = once(viewer, 'message');
      assert.deepEqual((await call('scene.setFloor', { floor: null })).result, { floor: null });
      assert.deepEqual(JSON.parse((await updated)[0]), { type: 'scene.floor', floor: null });
      const skyUpdated = once(viewer, 'message');
      assert.deepEqual((await call('scene.setSky', { sky: null })).result, { sky: null });
      assert.deepEqual(JSON.parse((await skyUpdated)[0]), { type: 'scene.sky', sky: null });
    } finally {
      viewer.terminate();
    }
  });

  await t.test('terrain assets validate, persist, and support offline height queries', async () => {
    const manifest = { columns: 2, rows: 2, spacingMeters: 1, elevationOffsetMeters: 0, elevationScaleMeters: 1 };
    const path = join(checkout, 'height.u16.gz');
    const bytes = gzipSync(Buffer.from([0, 0, 1, 0, 2, 0, 3, 0]));
    await writeFile(path, bytes);
    const params = { path, manifest };
    assert.equal((await call('terrain.upload', { ...params, manifest: { ...manifest, rows: 3 } })).error.code,
      'INVALID_PARAMETERS');
    const upload = await call('terrain.upload', params);
    assert.equal(upload.success, true);
    const asset = upload.result;
    assert.deepEqual((await call('terrain.list')).result, [asset]);
    assert.deepEqual((await call('terrain.get')).result, { terrain: null });
    const terrain = { terrainId: asset.id, origin: [10, 0, 20], spawn: [10.5, 20.5] };
    assert.equal((await call('terrain.set', { terrain: { ...terrain, spawn: [0, 0] } })).error.code, 'INVALID_PARAMETERS');
    assert.deepEqual((await call('terrain.set', { terrain })).result, { terrain });
    await call('scene.clear');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('terrain.get')).result, { terrain });
    const sample = { x: 10.5, z: 20.5 };
    assert.deepEqual(await state(), { connected: false });
    const heights = await Promise.all([call('terrain.getHeight', sample), call('terrain.getHeight', sample)]);
    assert.deepEqual(heights.map(reply => reply.result), [{ available: true, y: 1.5 }, { available: true, y: 1.5 }]);
    assert.deepEqual((await call('terrain.getHeight', { x: 11.1, z: 20.5 })).result, { available: false, reason: 'outside' });
    const response = await fetch(base + '/terrain/assets/' + asset.id);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);

    const { token } = await (await bootstrap(version)).json();
    const viewer = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const snapshot = JSON.parse((await once(viewer, 'message'))[0]);
      assert.deepEqual(snapshot.terrain, terrain);
      assert.deepEqual(snapshot.terrainAsset, asset);
      const raised = { ...terrain, origin: [10, 5, 20] };
      const update = once(viewer, 'message');
      assert.deepEqual((await call('terrain.set', { terrain: raised })).result, { terrain: raised });
      await update;
      assert.deepEqual((await call('terrain.getHeight', sample)).result, { available: true, y: 6.5 });
      const reset = once(viewer, 'message');
      assert.deepEqual((await call('terrain.set', { terrain: null })).result, { terrain: null });
      assert.equal(JSON.parse((await reset)[0]).terrain, null);
      assert.deepEqual((await call('terrain.getHeight', sample)).result, { available: false, reason: 'noTerrain' });
    } finally {
      viewer.terminate();
    }

    const meshId = (await call('mesh.list')).result[0].meshId;
    const terrainRef = { terrainId: asset.id, origin: terrain.origin };
    const recipe = { seed: 42, area: [0.4, 0.4], density: 25, terrain: terrainRef };
    const position = [10.5, 2, 20.5];
    const rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    const scale = [2, 2, 2];
    const create = { meshId, position, rotation, scale, recipe };
    assert.equal((await call('scatter.create', { ...create, position: [10, 2, 20] })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scatter.create', { ...create, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] })).error.code,
      'INVALID_PARAMETERS');
    const created = await call('scatter.create', create);
    assert.equal(created.success, true, JSON.stringify(created.error));
    const id = created.result.id;
    const samplePatch = async () => (await call('instances.get', { id, limit: 4 })).result.instances;
    const fitted = await samplePatch();
    assert.equal(fitted.length, 4);
    for (const { position: [x, y, z] } of fitted) {
      const wx = 10.5 + 2 * z;
      const wz = 20.5 - 2 * x;
      assert.ok(Math.abs(2 + 2 * y - (wx - 10 + 2 * (wz - 20))) < 1e-6);
    }
    assert.equal((await call('scene.update', { id, position: [10.55, 2, 20.5] })).success, true);
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('scatter.get', { id })).result.recipe, recipe);
    assert.deepEqual(await samplePatch(), fitted, 'collection edits do not change fitted transforms on restart');
    const refitted = await call('scatter.update', { id, recipe });
    assert.equal(refitted.success, true);
    const next = await samplePatch();
    assert.ok(Math.abs(next[0].position[1] - fitted[0].position[1] - 0.025) < 1e-6);
    const { terrain: ignored, ...flat } = recipe;
    assert.equal((await call('scatter.update', { id, recipe: flat })).success, true);
    assert.ok((await samplePatch()).every(({ position }) => position[1] === 0));
    const circle = { seed: 23, radius: 0.2, density: 100, terrain: terrainRef };
    assert.equal((await call('scatter.update', { id, recipe: { ...circle, area: [0.4, 0.4] } })).error.code,
      'INVALID_PARAMETERS');
    assert.equal((await call('scatter.update', { id, recipe: { ...circle, radius: 0 } })).error.code,
      'INVALID_PARAMETERS');
    const circular = await call('scatter.update', { id, recipe: circle });
    assert.equal(circular.result.instanceCount, Math.round(Math.PI * 0.2 ** 2 * 100));
    const ring = (await call('instances.get', { id, limit: circular.result.instanceCount })).result.instances;
    for (const { position: [x, y, z] } of ring) {
      assert.ok(Math.hypot(x, z) <= circle.radius);
      assert.ok(Math.abs(2 + 2 * y - (10.55 + 2 * z - 10 + 2 * (20.5 - 2 * x - 20))) < 1e-6);
    }
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('scatter.get', { id })).result.recipe, circle);
    assert.deepEqual((await call('instances.get', { id, limit: circular.result.instanceCount })).result.instances, ring);

  });

  await t.test('behavior definitions survive restart while browser actions stay temporary', async () => {
    await stopBridge();
    base = await startBridge(4096);
    await call('scene.clear');
    const { result: box } = await call('scene.create', { type: 'box' });
    const { result: volume } = await call('volume.create', {
      anchor: { kind: 'entity', id: box.id }, shape: { type: 'sphere', radius: 2 },
    });
    const { result: trigger } = await call('trigger.create', {
      once: true,
      source: { type: 'spatial', event: 'enter', volume: volume.id, target: {
        anchor: { kind: 'reference', reference: 'headset' },
      } },
      actions: [{ type: 'entity.setVisible', target: box.id, value: false }],
    });
    assert.ok(volume.id);
    assert.ok(trigger.id);
    assert.equal((await call('trigger.invoke', { id: trigger.id })).error.code, 'DISCONNECTED');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('trigger.get', { id: trigger.id })).result, trigger);
    assert.deepEqual((await call('volume.get', { id: volume.id })).result, volume);
    for (const file of ['controller-input', 'behavior-schema', 'behavior', 'detection']) {
      assert.equal((await fetch(base + '/' + file + '.js')).status, 200);
    }

    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const rendered = new Scene();
    const render = createSceneRenderer(rendered);
    const original = JSON.parse((await once(socket, 'message'))[0]);
    await render(original);
    const registry = createRegistry();
    render.registerBehaviors(registry);
    let sceneQueue = Promise.resolve();
    socket.on('message', data => {
      const message = JSON.parse(data);
      sceneQueue = sceneQueue.then(async () => {
        if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
        else await render(message);
      });
    });

    const mesh = rendered.getObjectByProperty('isMesh', true);
    assert.equal((await call('trigger.invoke', { id: trigger.id })).result.completed, 1);
    assert.equal(mesh.visible, false);
    assert.equal((await call('scene.get', { id: box.id })).result.visible, true);
    assert.equal((await call('trigger.inspect', { id: trigger.id })).result.consumed, true);
    await call('scene.update', { id: box.id, position: [1, 2, 3] });
    await call('trigger.inspect', { id: trigger.id });
    assert.equal(mesh.visible, false);
    await call('scene.update', { id: box.id, visible: true });
    await call('trigger.inspect', { id: trigger.id });
    assert.equal(mesh.visible, true);
    assert.deepEqual((await call('trigger.invoke', { id: trigger.id })).result, { fired: false });
    await call('trigger.rearm', { id: trigger.id });
    assert.equal((await call('trigger.invoke', { id: trigger.id })).result.completed, 1);
    const fresh = new Scene();
    await createSceneRenderer(fresh)(original);
    assert.equal(fresh.getObjectByProperty('isMesh', true).visible, true);
    const create = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const manual = actions => create('trigger.create', { source: { type: 'manual' }, actions });
    const showBox = { type: 'entity.setVisible', target: box.id, value: true };
    const { id: emitter } = await create('scene.create', { type: 'particleEmitter' });
    const spray = { type: 'particles.setEnabled', target: emitter, value: true };
    const { id: orphan } = await manual([spray]);
    const { id: dependent } = await manual([{ type: 'trigger.setEnabled', target: orphan, value: true }]);
    const { id: retained } = await manual([spray, showBox]);
    await create('scene.delete', { id: emitter });
    assert.equal((await call('trigger.inspect', { id: orphan })).error.code, 'OBJECT_NOT_FOUND');
    assert.equal((await call('trigger.get', { id: dependent })).error.code, 'OBJECT_NOT_FOUND');
    assert.deepEqual((await call('trigger.get', { id: retained })).result.definition.actions, [showBox]);
    assert.equal((await call('trigger.invoke', { id: retained })).result.completed, 1);

    await create('volume.delete', { id: volume.id });
    assert.equal((await call('trigger.inspect', { id: trigger.id })).error.code, 'OBJECT_NOT_FOUND');
    await stopBridge();
    const sceneFile = join(checkout, 'scene-data', 'scene.json');
    const saved = JSON.parse(await readFile(sceneFile, 'utf8'));
    assert.deepEqual(saved.behaviors.trigger.map(row => row.id), [retained]);
    saved.behaviors.trigger.push({ id: orphan, definition: { source: { type: 'manual' }, actions: [spray] } });
    await writeFile(sceneFile, JSON.stringify(saved));
    base = await startBridge(4096);
    assert.deepEqual((await call('trigger.list')).result.map(row => row.id), [retained]);
    assert.deepEqual((await call('trigger.get', { id: retained })).result.definition.actions, [showBox]);
    await call('scene.clear');
    assert.deepEqual((await call('trigger.list')).result, []);
  });

});
