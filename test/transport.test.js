import { tone, silentMp3 } from '../benchmarks/sound-fixtures.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createControllerInput } from '../client/controller-input.js';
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
import { AnimationMixer, Color, DoubleSide, ExtrudeGeometry, FrontSide, Object3D, Quaternion, Scene, Shape, Vector3 } from 'three';
import { instanceBytes, unpackInstances } from '../client/instance-format.js';
import { createRegistry, invalid } from '../client/operations.js';
import { sceneLoadOperation } from '../client/api-schema.js';
import { createParentTracking } from '../client/tracking.js';
import { createSceneRenderer } from '../client/scene.js';
import { createGround } from '../client/ground.js';
import { createTerrain } from '../client/terrain.js';
import { createFrameProfiler, profileOperation } from '../client/frame-profiler.js';
import { particleStatsOperation } from '../client/particle-schema.js';

function archBytes(halfWidth, includeAttributes = true, includeColors = false) {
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
  const bytes = Buffer.alloc(16 + position.count * ((includeAttributes ? 36 : 16) + (includeColors ? 12 : 0)));
  bytes.write('VRBM');
  bytes.writeUInt16LE(1, 4);
  bytes.writeUInt16LE((includeAttributes ? 3 : 0) | (includeColors ? 4 : 0), 6);
  bytes.writeUInt32LE(position.count, 8);
  bytes.writeUInt32LE(position.count / 3, 12);
  let offset = 16;
  for (const attribute of includeAttributes ? [position, normal, uv] : [position]) {
    for (const value of attribute.array) {
      bytes.writeFloatLE(value, offset);
      offset += 4;
    }
  }
  if (includeColors) {
    for (let i = 0; i < position.count; i++) {
      const channel = Math.floor(i / 3) % 3;
      for (let j = 0; j < 3; j++, offset += 4) bytes.writeFloatLE(j === channel ? 0.5 : 0, offset);
    }
  }
  for (let i = 0; i < position.count; i++, offset += 4) bytes.writeUInt32LE(i, offset);
  geometry.dispose();
  return bytes;
}

async function bridgeFixture(t) {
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
  return { checkout, source, transcriptPath, transcriptMessage, startBridge, stopBridge };
}

test('local HTTP transport correlates requests, authenticates and never replays', { timeout: 12000 }, async t => {
  const { checkout, source, transcriptPath, transcriptMessage, startBridge, stopBridge } = await bridgeFixture(t);
  let base = await startBridge();
  const post = body => fetch(base + '/execute', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const state = async () => (await fetch(base + '/state')).json();
  const call = async (operation, params = {}) => (await post({ operation, params })).json();
  const version = (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
  await t.test('managed lighting defaults, grouping and edits survive reconnect and restart', async () => {
    const run = async (operation, params) => {
      const result = await call(operation, params);
      assert.equal(result.success, true, JSON.stringify(result.error));
      return result.result;
    };
    const defaults = (await run('scene.list', { filter: { type: 'light' } })).items;
    assert.deepEqual(defaults.map(({ light }) => light.kind), ['hemisphere', 'directional']);
    await run('scene.update', { id: defaults[0].id, light: { intensity: 1 } });
    assert.equal((await run('scene.get', { id: defaults[0].id })).light.intensity, 1);
    assert.equal((await call('scene.update', { id: defaults[1].id, light: { direction: [0, 0, 0] } })).error.code,
      'INVALID_PARAMETERS');
    const shadow = { quality: 'low', maxDistance: 3, updateHz: 15, filter: 'nearest', softness: 1 };
    const shadows = { enabled: true, floorReceives: true, terrainReceives: false };
    assert.equal((await call('scene.update', { id: defaults[0].id, light: { shadow } })).error.code, 'INVALID_PARAMETERS');
    await run('environment.update', { shadows });
    const bulb = await run('scene.create', { type: 'light',
      name: 'Cabin light', position: [2, 3, 4], light: { shadow, kind: 'point', color: '#ffe1b0', intensity: 8, range: 4 },
    });
    assert.equal((await call('scene.update', { id: bulb.id, light: { range: 0 } })).error.code, 'INVALID_PARAMETERS');
    const group = await run('group.create', { label: 'Lamp assembly', children: [bulb.id] });
    assert.deepEqual(group.position, [2, 3, 4]);
    assert.deepEqual((await run('group.get', { id: group.id })).children, [bulb.id]);
    await run('scene.update', { id: bulb.id, positionSpace: 'local', position: [1, 0, 0] });
    await run('scene.update', { id: group.id, position: [1, 2, 3], scale: 2 });
    await stopBridge();
    base = await startBridge();
    const saved = await run('scene.get', { id: bulb.id });
    assert.equal(saved.parent.id, group.id);
    assert.equal(saved.light.range, 4);
    assert.deepEqual(saved.light.shadow, shadow);
    assert.deepEqual((await run('environment.get')).shadows, shadows);
    await run('environment.reset', { sections: ['shadows'] });
    const session = await fetch(base + '/session', {
      headers: { 'X-VRBridge-Client': '1', 'X-VRBridge-Version': version },
    });
    const { token } = await session.json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const scene = new Scene();
      const render = createSceneRenderer(scene);
      await render(JSON.parse((await once(socket, 'message'))[0]));
      const point = scene.getObjectByProperty('isPointLight', true);
      assert.deepEqual(point.position.toArray(), [3, 2, 3]);
      assert.equal(point.distance, 4);
      assert.equal(point.castShadow, false);
      const changed = once(socket, 'message');
      await run('scene.update', { id: group.id, visible: false });
      await render(JSON.parse((await changed)[0]));
      assert.equal(point.visible, false);
      const deleted = once(socket, 'message');
      await run('scene.delete', { id: bulb.id });
      await render(JSON.parse((await deleted)[0]));
      assert.equal(point.parent, null);
    } finally {
      socket.terminate();
    }
    for (const { id } of defaults) await run('scene.delete', { id });
    await run('scene.delete', { cascade: true, id: group.id });
    await stopBridge();
    base = await startBridge();
    assert.deepEqual((await run('scene.list', { filter: { type: 'light' } })).items, []);
  });
  const page = await fetch(base + '/');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const viewerHTML = await page.text();
  assert.ok(viewerHTML.includes(`<span class="version">v${version}</span>`));
  const { version: threeVersion } = JSON.parse(await readFile(source('node_modules/three/package.json'), 'utf8'));
  const threePath = `/vendor/three/${threeVersion}`;
  assert.ok(viewerHTML.includes(`"three":"${threePath}/three.module.js"`));
  assert.ok(viewerHTML.includes(`"three/addons/":"${threePath}/"`));
  const vendorCache = 'public, max-age=31536000, immutable';
  for (const name of ['three.module', 'three.core']) {
    const module = await fetch(`${base}${threePath}/${name}.js`);
    assert.equal(module.status, 200);
    assert.equal(module.headers.get('cache-control'), vendorCache);
    const source = await module.text();
    if (name === 'three.module') assert.ok(source.includes("'./three.core.js'"));
  }
  await t.test('viewer can fetch every local module in the startup import graph', async () => {
    const paths = new Set(['/client.js', '/vendor/tactile/core.js', '/vendor/tactile/layout.js', '/vendor/tactile/xr.js']);
    for (const path of paths) {
      const module = await fetch(base + path);
      assert.equal(module.status, 200, path);
      assert.match(module.headers.get('content-type'), /javascript/, path);
      const code = await module.text();
      for (const [, specifier] of code.matchAll(/\b(?:from|import)\s*['"](\.{1,2}\/[^'"]+|\/[^'"]+)['"]/g)) {
        paths.add(new URL(specifier, module.url).pathname);
      }
    }
    assert.ok(paths.has('/random-expression.js') && paths.has('/spatial-query.js'));
  });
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
  assert.equal((await call('diagnostics.profile')).error.code, 'DISCONNECTED');
  const pose = await fetch(base + '/pose');
  assert.equal(pose.status, 503);
  assert.deepEqual(await pose.json(), { pose: null, reason: 'disconnected' });
  const { result: [savedArch] } = await call('scene.list');
  assert.equal(savedArch.name, 'Arch');
  assert.equal((await call('scene.create', {
    type: 'box', position: { ref: 'markedPosition', offset: [0, 0, 0] },
  })).error.code, 'DISCONNECTED');
  assert.equal((await post({ operation: 'test.echo' })).status, 404);
  assert.equal((await post({ operation: 'scene.create', params: { type: 'unknown' } })).status, 400);
  await t.test('discovery, live quotas, readiness and missing path classification', async () => {
    const summary = (await call('api.describe', { namespace: 'material', detail: 'summary' })).result.operations;
    assert.equal(summary.length, 5);
    assert.ok(summary.every(row => row.name.startsWith('material.') && !row.parameters));
    const single = (await call('api.describe', { operation: 'scene.create' })).result.operations;
    assert.equal(single.length, 1);
    assert.ok(single[0].parameters.oneOf);
    const { result } = await call('api.capacity');
    assert.equal(result.maxRequestBytes, 256);
    assert.equal(result.objects.used, (await call('scene.list')).result.length);
    assert.equal(result.objects.remaining, result.objects.limit - result.objects.used);
    assert.equal(result.maxBatchOperations, 256);
    assert.equal(result.behaviors.trigger.limit, 256);
    assert.equal((await post({ operation: 'path.get', params: { id: 'path-123' } })).status, 404);
    const status = (await call('diagnostics.status')).result;
    assert.equal(status.connected, false);
    assert.equal(status.trackingAvailable, null);
    assert.equal(status.serverVersion, version);
  });
  const discovery = await (await post({ operation: 'api.describe' })).json();
  assert.equal(discovery.success, true);
  assert.deepEqual(discovery.result.operations.map(operation => operation.name), [
    'api.describe', 'api.capacity', 'diagnostics.status', 'spawn.getLimits', 'spawn.setLimits', 'assembly.create', 'assembly.capture', 'assembly.replace', 'assembly.dependencies', 'assembly.get', 'assembly.list', 'assembly.delete', 'assembly.instantiate',
    'material.create', 'material.update', 'material.get', 'material.list', 'material.delete', 'scene.dependencies', 'scene.clone',
    'entity.capabilities', 'scene.summary', 'group.create', 'group.get', 'parent.set', 'group.ungroup',
    'instances.create', 'instances.replace', 'instances.add', 'instances.update', 'instances.remove', 'instances.get',
    'scene.create', 'scene.update', 'scene.get', 'scene.list', 'scene.delete', 'environment.get', 'environment.update', 'environment.reset', 'scene.getLocomotion', 'scene.setLocomotion', 'scene.clear',
    'terrain.getHeight',
    'clip.create', 'clip.get', 'clip.list', 'clip.delete', 'clip.bind',
    'animation.create', 'animation.update', 'animation.get', 'animation.list', 'animation.delete',
    'animation.play', 'animation.resume', 'animation.stop', 'animation.pause', 'animation.seek',
    'path.create', 'path.get', 'path.list', 'path.delete', 'path.sample', 'scene.getTransform', 'scene.inspectTransform',
    'particles.play', 'particles.resume', 'particles.pause', 'particles.reset', 'particles.stats',
    'sound.upload', 'sound.list', 'sound.delete',
    'state.create', 'state.update', 'state.get', 'state.list', 'state.delete',
    'shadow.upload', 'shadow.get', 'shadow.list', 'shadow.bake', 'shadow.inspect', 'shadow.validateBake', 'shadow.bakeAll', 'shadow.visualize',
    'shadow.usage', 'shadow.delete', 'shadow.prune',
    'physics.create', 'physics.replace', 'physics.get', 'physics.list', 'physics.delete', 'physics.getSettings', 'physics.setSettings', 'volume.create', 'volume.replace', 'volume.get', 'volume.list', 'volume.delete',
    'trigger.create', 'trigger.replace', 'trigger.get', 'trigger.list', 'trigger.delete',
    'pressable.create', 'pressable.replace', 'pressable.get', 'pressable.list', 'pressable.delete',
    'control.create', 'control.replace', 'control.get', 'control.list', 'control.delete',
    'timer.create', 'timer.replace', 'timer.get', 'timer.list', 'timer.delete',
    'motion.create', 'motion.replace', 'motion.get', 'motion.list', 'motion.delete',
    'navigation.bake', 'navigation.rebuild', 'navigation.getMap', 'navigation.listMaps', 'navigation.deleteMap',
    'navigation.findPath', 'navigation.nearestPoint', 'navigation.raycast', 'navigation.distanceToWall', 'navigation.moveAlongSurface', 'navigation.randomReachable',
    'navigation.create', 'navigation.replace', 'navigation.get', 'navigation.list', 'navigation.delete',
    'model.inspectPose', 'navigation.inspect', 'navigation.stats', 'navigation.debug',
    'spawn.stats', 'spawn.list', 'spawn.inspect', 'volume.inspect', 'animation.inspect', 'sound.inspect', 'player.inspectAttachment', 'player.inspectLocomotion', 'spatial.cast', 'spatial.query', 'state.inspect', 'state.inspectAll', 'physics.raycast', 'physics.raycastAll', 'physics.shapeCast', 'physics.inspect', 'physics.stats', 'motion.inspect', 'timer.inspect', 'control.inspect', 'control.setValue', 'action.execute',
    'trigger.invoke', 'trigger.rearm', 'trigger.inspect', 'pressable.inspect', 'scene.validateBatch', 'scene.applyBatch', 'model.import', 'model.get', 'model.list',
    'scene.exportGlb', 'player.getPose', 'player.getMarkedPosition', 'player.getParentFrames', 'diagnostics.sceneLoad', 'input.getMode', 'input.setMode', 'input.getThumbsticks', 'diagnostics.capture', 'diagnostics.captureStatus', 'diagnostics.profile',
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

  const profiler = createFrameProfiler();
  profiler.record(0, 1, null, { calls: 3, triangles: 12 }, 4);
  const viewerProfile = createRegistry();
  viewerProfile.registerDefinition(profileOperation, () => profiler.snapshot());
  let inputMode = 'default';
  const commands = [];
  let interrupt;
  let waitForInterrupt = false;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  socket.on('message', async data => {
    const message = JSON.parse(data);
    if (message.operation === 'diagnostics.profile') {
      socket.send(JSON.stringify(await viewerProfile.dispatch(message)));
    }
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
  assert.deepEqual((await call('diagnostics.profile')).result, profiler.snapshot());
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
    id: savedArch.id, position: { ref: 'markedPosition', offset: [0, 0.25, 0] },
  });
  assert.deepEqual(movedArch.position, [5, 1.25, -6]);
  assert.deepEqual(await delta, { type: 'scene.upsert', object: movedArch,
    behaviorProperties: { position: true, visible: false, emission: false } });

  const track = await call('animation.create', {
    targetId: movedArch.id, property: 'position', loop: 'repeat', startup: 'playing',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 20, value: [0, 1, 0] }],
  });
  assert.equal(track.success, true, JSON.stringify(track.error));
  const animationId = track.result.id;
  await call('animation.pause', { id: animationId });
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
  assert.ok(concurrent.every(({ success }) => success));
  assert.equal(new Set(concurrent.map(({ result }) => result.id)).size, 2);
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
      base = await startBridge();
      assert.deepEqual((await call('texture.list')).result, [wood]);
      assert.deepEqual(Buffer.from(await (await fetch(base + '/assets/' + wood.id)).arrayBuffer()), woodPng);
      assert.equal((await call('mesh.list')).result.length, 3);
      assert.deepEqual(Buffer.from(await (await fetch(base + '/mesh/uploads/' + meshId)).arrayBuffer()), archBytes(0.5));
      assert.deepEqual(await readdir(instancesDir), [asset]);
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
      assert.deepEqual((await call('scene.list')).result.map(({ light }) => light.kind), ['hemisphere', 'directional']);
      for (const operation of ['mesh.list', 'texture.list']) {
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
    assert.equal((await call('instances.create', { meshId, recipe: { ...recipe, density: 1000 } })).error.code,
      'INSTANCE_LIMIT');
    const { result: patch } = await call('instances.create', { meshId, recipe, material: { doubleSided: true } });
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
    assert.equal((await call('instances.replace', { id, recipe: { ...recipe, uniformScale: [1.3, 0.7] } })).error.code,
      'INVALID_PARAMETERS');

    await stopBridge();
    base = await startBridge();
    assert.deepEqual(await sample(), original);
    assert.deepEqual((await call('instances.get', { id })).result, { collection: patch, recipe });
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
    assert.equal((await call('instances.replace', { id, recipe: nextRecipe })).result.instanceCount, 4);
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
      assert.equal((await call('instances.replace', { id, recipe: { ...recipe, density: 0 } })).result.instanceCount, 0);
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
    const { result: box } = await call('scene.create', { type: 'roundedBox', walkable: true, collidable: true, geometry: { segments: 2 } });
    assert.equal(box.geometry.segments, 2);
    assert.equal(box.walkable, true);
    assert.equal(box.collidable, true);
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
    assert.deepEqual((await call('group.get', { id: 'Assembly' })).result, { group, children: [collection.id] });
    assert.deepEqual((await call('instances.get', { id: collection.id, limit: 1 })).result, instances);
    const { result: [restoredPath, restoredScale] } = await call('animation.list', { targetId: 'Assembly' });
    assert.deepEqual((await call('animation.get', { id: restoredScale.id })).result, scaleTrack);
    assert.equal(restoredPath.playback.status, 'paused');
    assert.deepEqual((await call('animation.get', { id: restoredPath.id })).result, track);
    await call('animation.pause', { id: track.id });
    await call('animation.seek', { id: track.id, time: 0 });
    await call('animation.seek', { id: scaleTrack.id, time: 1 });
    const { result: transform } = await call('scene.getTransform', { id: group.id });
    assert.equal(transform.authored.scale, 2);
    assert.equal(transform.evaluated.scale, 4);
    await call('animation.seek', { id: scaleTrack.id, time: 0 });
    const before = (await call('scene.getTransform', { id: collection.id })).result.world.evaluated.position;
    assert.equal((await call('group.ungroup', { id: 'Assembly' })).success, true);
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
    assert.deepEqual((await call('group.get', { id: group.id })).result, { group, children: [child.id] });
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
    assert.equal(manifest.format, 11);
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
    render.registerBehaviors(registry);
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
    const burst = { type: 'particles.burst', target: emitter.id, position: [1, 2, 3], count: 12 };
    const preview = await call('action.execute', { actions: [burst] });
    const [{ index, target, ...statsBurst }] = preview.result.bursts;
    assert.equal(index, 0);
    assert.equal(target, emitter.id);
    assert.deepEqual(statsBurst, { requested: 12, spawned: 12, skipped: 0, position: burst.position });
    assert.deepEqual((await call('particles.stats', { id: emitter.id })).result.lastBurst, statsBurst);
    assert.equal(stats.simulationSpace, 'world');
    assert.equal((await call('particles.stats', { id: disabled.id })).result.submittedSlots, 0);
    await call('particles.pause', { id: emitter.id });
    assert.equal((await call('particles.stats', { id: emitter.id })).result.paused, true);
    await call('particles.reset', { id: emitter.id });
    assert.equal((await call('particles.stats', { id: emitter.id })).result.submittedSlots, 0);
    assert.equal((await call('particles.resume', { id: emitter.id })).result.paused, false);
  });

  await t.test('floor and sky reach connected viewers and persist until reset', async () => {
    assert.deepEqual((await call('environment.get')).result.floor, null);
    assert.deepEqual((await call('environment.get')).result.floorVisible, true);
    assert.equal((await call('environment.update', { floorVisible: 'false' })).error.code, 'INVALID_PARAMETERS');
    const dryRun = await call('scene.validateBatch', { operations: [
      { operation: 'environment.update', params: { floorVisible: false } },
    ] });
    assert.equal(dryRun.result.valid, true);
    assert.deepEqual((await call('environment.get')).result.floorVisible, true);
    assert.equal((await call('environment.update', { floor: { textureId: wood.id, tileSize: 0 } })).error.code,
      'INVALID_PARAMETERS');
    assert.equal((await call('environment.update', { floor: { textureId: 'f'.repeat(64), tileSize: 2 } })).error.code,
      'TEXTURE_NOT_FOUND');
    assert.deepEqual((await call('environment.update', { floor: { color: '#AABBCC' } })).result.floor, { color: '#aabbcc' });
    assert.deepEqual((await call('environment.get')).result.sky, null);
    assert.equal((await call('environment.update', { sky: { horizon: '#aabbcc' } })).error.code, 'INVALID_PARAMETERS');
    const sky = { horizon: '#cad5de', overhead: '#18366f' };
    assert.deepEqual((await call('environment.update', { sky: { ...sky, horizon: '#CAD5DE' } })).result.sky, sky);
    assert.equal((await call('environment.update', { sky: { textureId: wood.id } })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('environment.update', { sky: { textureId: 'f'.repeat(64) } })).error.code, 'TEXTURE_NOT_FOUND');
    const panoramaPath = join(checkout, 'panorama.png');
    await writeFile(panoramaPath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==', 'base64',
    ));
    const uploaded = await call('texture.upload', { name: 'panorama', path: panoramaPath });
    assert.equal(uploaded.success, true);
    const panorama = { textureId: uploaded.result.id, yaw: 90 };
    assert.deepEqual((await call('environment.update', { sky: panorama })).result.sky, panorama);
    const floor = { textureId: wood.id, tileSize: 2.5 };
    assert.deepEqual((await call('environment.update', { floor })).result.floor, floor);
    assert.deepEqual((await call('environment.update', { floorVisible: false })).result.floorVisible, false);
    const fog = { color: '#bacbd8', startDistance: 100, endDistance: 300 };
    assert.equal((await call('environment.update', { viewDistance: 350, fog })).success, true);
    for (const patch of [{ viewDistance: 299 }, { fog: { ...fog, startDistance: 300 } }, { fog: { ...fog, startDistance: -1 } },
      { viewDistance: 0 }, { fog: { ...fog, color: 'red' } }, { viewDistance: null }]) {
      assert.equal((await call('environment.update', patch)).error.code, 'INVALID_PARAMETERS');
    }
    await call('scene.clear');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('environment.get')).result.floor, floor);

    const { token } = await (await bootstrap(version)).json();
    const viewer = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const snapshot = JSON.parse((await once(viewer, 'message'))[0]);
      assert.deepEqual(snapshot.floor, floor);
      assert.equal(snapshot.floorVisible, false);
      assert.deepEqual((await call('environment.get')).result.floorVisible, false);
      assert.deepEqual(snapshot.fog, fog);
      assert.equal(snapshot.viewDistance, 350);
      const viewChange = once(viewer, 'message');
      assert.equal((await call('environment.reset', { sections: ['fog'] })).result.viewDistance, 350);
      assert.deepEqual(JSON.parse((await viewChange)[0]), { type: 'scene.view', viewDistance: 350, fog: null });
      assert.deepEqual(snapshot.sky, panorama);
      assert.deepEqual((await call('environment.get')).result.sky, panorama);
      const updated = once(viewer, 'message');
      assert.deepEqual((await call('environment.update', { floor: null })).result.floor, null);
      assert.deepEqual(JSON.parse((await updated)[0]), { type: 'scene.floor', floor: null });
      assert.deepEqual((await call('environment.get')).result.floorVisible, false);
      const visibilityUpdated = once(viewer, 'message');
      assert.deepEqual((await call('environment.update', { floorVisible: true })).result.floorVisible, true);
      assert.deepEqual(JSON.parse((await visibilityUpdated)[0]), { type: 'scene.floorVisibility', visible: true });
      const skyUpdated = once(viewer, 'message');
      assert.deepEqual((await call('environment.update', { sky: null })).result.sky, null);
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
    assert.deepEqual((await call('environment.get')).result.terrain, null);
    const terrain = { terrainId: asset.id, origin: [10, 0, 20], spawn: [10.5, 20.5] };
    assert.equal((await call('environment.update', { terrain: { ...terrain, spawn: [0, 0] } })).error.code, 'INVALID_PARAMETERS');
    assert.deepEqual((await call('environment.update', { terrain })).result.terrain, terrain);
    await call('scene.clear');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('environment.get')).result.terrain, terrain);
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
      assert.deepEqual((await call('environment.update', { terrain: raised })).result.terrain, raised);
      await update;
      assert.deepEqual((await call('terrain.getHeight', sample)).result, { available: true, y: 6.5 });
      const reset = once(viewer, 'message');
      assert.deepEqual((await call('environment.update', { terrain: null })).result.terrain, null);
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
    assert.equal((await call('instances.create', { ...create, position: [10, 2, 20] })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('instances.create', { ...create, rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] })).error.code,
      'INVALID_PARAMETERS');
    const created = await call('instances.create', create);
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
    assert.deepEqual((await call('instances.get', { id })).result.recipe, recipe);
    assert.deepEqual(await samplePatch(), fitted, 'collection edits do not change fitted transforms on restart');
    const refitted = await call('instances.replace', { id, recipe });
    assert.equal(refitted.success, true);
    const next = await samplePatch();
    assert.ok(Math.abs(next[0].position[1] - fitted[0].position[1] - 0.025) < 1e-6);
    const { terrain: ignored, ...flat } = recipe;
    assert.equal((await call('instances.replace', { id, recipe: flat })).success, true);
    assert.ok((await samplePatch()).every(({ position }) => position[1] === 0));
    const circle = { seed: 23, radius: 0.2, density: 100, terrain: terrainRef };
    assert.equal((await call('instances.replace', { id, recipe: { ...circle, area: [0.4, 0.4] } })).error.code,
      'INVALID_PARAMETERS');
    assert.equal((await call('instances.replace', { id, recipe: { ...circle, radius: 0 } })).error.code,
      'INVALID_PARAMETERS');
    const circular = await call('instances.replace', { id, recipe: circle });
    assert.equal(circular.result.instanceCount, Math.round(Math.PI * 0.2 ** 2 * 100));
    const ring = (await call('instances.get', { id, limit: circular.result.instanceCount })).result.instances;
    for (const { position: [x, y, z] } of ring) {
      assert.ok(Math.hypot(x, z) <= circle.radius);
      assert.ok(Math.abs(2 + 2 * y - (10.55 + 2 * z - 10 + 2 * (20.5 - 2 * x - 20))) < 1e-6);
    }
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('instances.get', { id })).result.recipe, circle);
    assert.deepEqual((await call('instances.get', { id, limit: circular.result.instanceCount })).result.instances, ring);

    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const texture = await run('scene.create', {
      type: 'box', name: 'Base material fallback', material: { textureId: wood.id, color: '#123456' },
    });
    await run('environment.update', { floor: { textureId: wood.id, tileSize: 2 } });
    await run('environment.update', { floorVisible: false });
    await run('environment.update', { terrain });
    const scenePath = join(checkout, 'scene-data', 'scene.json');
    const saved = await readFile(scenePath, 'utf8');
    const assets = [
      join(checkout, 'scene-data', 'terrain', asset.id, 'height.u16.gz'),
      join(checkout, 'scene-data', 'meshes', meshId, 'mesh.bin'),
      join(checkout, 'scene-data', 'textures', wood.id, 'image'),
    ];
    await stopBridge();
    for (const file of assets) await rename(file, file + '.backup');
    base = await startBridge(4096);
    assert.equal(await readFile(scenePath, 'utf8'), saved);
    assert.deepEqual((await run('environment.get')).terrain, terrain);
    assert.equal((await run('scene.get', { id: texture.id })).material.textureId, wood.id);
    assert.deepEqual((await run('instances.get', { id })).recipe, circle);
    assert.equal((await call('instances.get', { id, limit: 4 })).error.code, 'OBJECT_NOT_FOUND');
    const degradedSession = await (await bootstrap(version)).json();
    const recoveredViewer = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version,
      degradedSession.token, { origin: base });
    try {
      const snapshot = JSON.parse((await once(recoveredViewer, 'message'))[0]);
      assert.equal(snapshot.terrainAsset, null);
      assert.deepEqual(snapshot.unavailableScatter, [{ id, terrainId: asset.id }]);
      const scene = new Scene();
      const textures = { acquire: () => ({ ready: Promise.reject(new Error('Texture unavailable')), release() {} }) };
      const ground = createGround(scene, textures);
      const terrainRenderer = createTerrain(scene, active => ground.setTerrainActive(active));
      const render = createSceneRenderer(scene, undefined, { ground, textures, terrain: terrainRenderer });
      const registry = createRegistry();
      render.registerDiagnostics(registry);
      const report = async () => (await registry.dispatch({ operation: sceneLoadOperation.name, params: {} })).result;
      assert.equal((await report()).available, false);
      const count = await render({ ...snapshot, objects: snapshot.objects.filter(object => object.id === texture.id) });
      const box = scene.getObjectByName('Base material fallback');
      assert.equal(box.material.color.getHexString(), '123456');
      assert.equal(box.material.map, null);
      assert.equal(ground.material.map, null);
      assert.equal(scene.children[0].visible, true);
      assert.equal(terrainRenderer.active, false);
      assert.equal(count, 4);
      const load = await report();
      assert.equal(invalid(load, sceneLoadOperation.response), null);
      assert.equal(load.available, true);
      assert.deepEqual(load.objects.find(row => row.id === texture.id), {
        id: texture.id, status: 'fallback',
        resources: [{ kind: 'texture', assetId: wood.id, status: 'fallback', reason: 'Texture unavailable' }],
      });
      assert.equal(load.objects.find(row => row.id === id).resources[0].assetId, asset.id);
      assert.equal(load.environment.find(row => row.id === 'terrain').status, 'fallback');
    } finally {
      recoveredViewer.terminate();
    }
    await run('scene.update', { id: texture.id, position: [1, 2, 3] });
    await stopBridge();
    for (const file of assets) await rename(file + '.backup', file);
    base = await startBridge(4096);
    assert.deepEqual((await run('instances.get', { id, limit: circular.result.instanceCount })).instances, ring);
    assert.deepEqual(await run('terrain.getHeight', sample), { available: true, y: 1.5 });
    await run('environment.update', { terrain: null });
    await run('environment.update', { floorVisible: true });
  });

  await t.test('spatial queries use saved sets and follow animated parents in the viewer', async () => {
    async function run(operation, params) {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    }
    await run('scene.clear');
    const door = await run('scene.create', { type: 'box' });
    const group = await run('group.create', { label: 'Track', children: [door.id] });
    const animation = await run('animation.create', {
      targetId: group.id, property: 'position',
      path: { interpolation: 'linear', closed: false, points: [[0, 0, 0], [5, 0, 0]] },
      motion: { mode: 'constant-speed', speed: 5 },
    });
    const anchor = { ref: 'entity', id: door.id };
    const volume = await run('volume.create', {
      anchor, shape: { type: 'box', dimensions: [1, 2, 0.1] },
      querySets: ['occluders', 'solid'],
    });
    const endpoint = async z => ({ ref: 'entity', id: (await run('scene.create', { type: 'box', position: [0,0,z] })).id });
    const from = await endpoint(-2), to = await endpoint(2);
    const sight = await run('trigger.create', {
      source: { type: 'lineOfSight', event: 'clear', set: 'occluders', from, to },
      actions: [{ type: 'entity.setVisible', target: door.id, value: false }],
    });
    assert.equal((await call('volume.create', {
      anchor, shape: { type: 'cone', length: 2, halfAngle: 30 }, querySets: ['occluders'],
    })).error.code, 'INVALID_PARAMETERS');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual(await run('volume.get', { id: volume.id }), volume);
    assert.deepEqual((await run('scene.summary')).volumes, [
      { id: volume.id, anchor, querySets: ['occluders', 'solid'] },
    ]);
    const query = { set: 'occluders', position: [0, 0, 0], shape: { type: 'sphere', radius: 0.2 } };
    assert.equal((await call('spatial.query', query)).error.code, 'DISCONNECTED');

    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const render = createSceneRenderer(new Scene());
      const registry = createRegistry();
      render.registerBehaviors(registry);
      await render(JSON.parse((await once(socket, 'message'))[0]));
      socket.on('message', async data => {
        socket.send(JSON.stringify(await registry.dispatch(JSON.parse(data))));
      });
      const expected = [{ id: volume.id, anchor }];
      const initial = await run('spatial.query', query);
      assert.deepEqual(initial.matches, expected);
      const cast = { set: 'occluders', from: [0,0,-2], to: [0,0,2] };
      assert.equal((await run('spatial.cast', cast)).hit.id, volume.id);
      render.tick();
      assert.equal((await run('trigger.inspect', { id: sight.id })).overlap, false);
      assert.equal(initial.boundsUpdated, 1);
      assert.equal((await run('spatial.query', { ...query, set: 'solid' })).boundsUpdated, 0);
      assert.deepEqual((await run('spatial.query', { ...query, set: 'other' })).matches, []);

      const closed = once(socket, 'close');
      socket.close();
      await closed;
      async function local(operation, params) {
        const reply = await registry.dispatch({ requestId: 'local', operation, params });
        assert.equal(reply.success, true, JSON.stringify(reply.error));
        return reply.result;
      }
      await local('action.execute', { actions: [{ type: 'animation.seek', target: animation.id, time: 1 }] });
      render.tick();
      const inspected = await local('trigger.inspect', { id: sight.id });
      assert.equal(inspected.overlap, true);
      assert.equal(inspected.last.completed, 1);
      assert.equal((await local('spatial.cast', cast)).hit, null);
      const moved = await local('spatial.query', query);
      assert.deepEqual(moved.matches, []);
      assert.equal(moved.tested, 0);
      assert.equal(moved.boundsUpdated, 0); // The sight trigger refreshed the shared cache.
      assert.deepEqual((await local('spatial.query', { ...query, position: [5, 0, 0] })).matches, expected);
    } finally {
      socket.terminate();
    }
  });

  await t.test('behavior definitions survive restart while browser actions stay temporary', async () => {
    await stopBridge();
    base = await startBridge(4096);
    await call('scene.clear');
    const { result: box } = await call('scene.create', { type: 'box' });
    const { result: assembly } = await call('group.create', { label: 'Controls', children: [box.id] });
    const { result: volume } = await call('volume.create', {
      anchor: { ref: 'entity', id: box.id }, shape: { type: 'sphere', radius: 2 },
    });
    const { result: trigger } = await call('trigger.create', {
      once: true,
      source: { type: 'spatial', event: 'enter', volume: volume.id, targets: [{
        anchor: { ref: 'headset' },
      }] },
      actions: [{ type: 'entity.setVisible', target: box.id, value: false }],
    });
    const { result: pressable } = await call('pressable.create', {
      target: box.id, axis: [0, -5, 0], shape: { type: 'box', dimensions: [0.1, 0.1, 0.08] },
      travel: 0.02, threshold: 0.015, returnSpeed: 0.1,
    });
    const { result: press } = await call('trigger.create', {
      source: { type: 'pressable', event: 'press', pressable: pressable.id },
      actions: [{ type: 'entity.setVisible', target: box.id, value: false }],
    });
    const playerControl = await call('control.create', {
      min: 0, max: 10, initial: 0, inputs: [{ pressable: pressable.id, rate: 1 }], tracks: [],
      playerPosition: { atMin: [0, 0, 0], atMax: [0, -10, 0] },
    });
    assert.equal(playerControl.success, true, JSON.stringify(playerControl.error));
    assert.ok(volume.id);
    assert.ok(trigger.id);
    assert.equal((await call('scene.inspectTransform', { id: box.id })).error.code, 'DISCONNECTED');
    assert.equal((await call('trigger.invoke', { id: trigger.id })).error.code, 'DISCONNECTED');
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('trigger.get', { id: trigger.id })).result, trigger);
    assert.deepEqual((await call('volume.get', { id: volume.id })).result, volume);
    assert.deepEqual((await call('pressable.list')).result, [pressable]);
    assert.deepEqual((await call('trigger.get', { id: press.id })).result, press);
    assert.deepEqual((await call('control.get', { id: playerControl.result.id })).result, playerControl.result);
    const { result: summary } = await call('scene.summary');
    assert.equal(summary.source, 'savedScene');
    assert.equal(summary.objectCount, 2);
    assert.deepEqual(summary.entities, [{ id: assembly.id, type: 'group', label: 'Controls', childCount: 1 }]);
    assert.deepEqual(summary.volumes, [{ id: volume.id, anchor: { ref: 'entity', id: box.id } }]);
    assert.deepEqual(summary.pressables, [{ id: pressable.id, target: box.id }]);
    assert.deepEqual(summary.controls, [{
      id: playerControl.result.id, pressables: [pressable.id], tracks: [], drivesPlayer: true,
    }]);
    assert.deepEqual(summary.triggers[0], {
      id: trigger.id, source: { type: 'spatial', event: 'enter', volume: volume.id, targetCount: 1 },
      actions: [{ type: 'entity.setVisible', target: box.id }],
    });
    assert.equal((await call('diagnostics.sceneLoad')).error.code, 'DISCONNECTED');
    for (const file of ['controller-input', 'behavior-schema', 'behavior', 'detection', 'pressable']) {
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
    render.registerDiagnostics(registry);
    let sceneQueue = Promise.resolve();
    socket.on('message', data => {
      const message = JSON.parse(data);
      sceneQueue = sceneQueue.then(async () => {
        if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
        else await render(message);
      });
    });

    const mesh = rendered.getObjectByProperty('isMesh', true);
    const { result: load } = await call('diagnostics.sceneLoad');
    assert.equal(load.available, true);
    const sample = (await call('scene.inspectTransform', { id: 'Controls' })).result;
    assert.equal(sample.id, assembly.id);
    assert.equal(sample.available, true);
    assert.equal(sample.source, 'runtime');
    assert.equal(sample.world.matrix.length, 16);
    assert.deepEqual(load.objects.find(row => row.id === box.id), { id: box.id, status: 'loaded', resources: [] });
    assert.deepEqual((await call('pressable.inspect', { id: pressable.id })).result, {
      id: pressable.id, enabled: true, contact: false, activated: false, depression: 0, lastCancellation: null,
    });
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

    await create('pressable.delete', { id: pressable.id });
    assert.equal((await call('trigger.get', { id: press.id })).error.code, 'OBJECT_NOT_FOUND');
    await create('volume.delete', { id: volume.id });
    assert.equal((await call('trigger.inspect', { id: trigger.id })).error.code, 'OBJECT_NOT_FOUND');
    await stopBridge();
    const sceneFile = join(checkout, 'scene-data', 'scene.json');
    const saved = JSON.parse(await readFile(sceneFile, 'utf8'));
    assert.deepEqual(saved.behaviors.trigger.map(row => row.id), [retained]);
    saved.behaviors.trigger.push({ id: orphan, definition: { source: { type: 'manual' }, actions: [spray] } });
    await writeFile(sceneFile, JSON.stringify(saved));
    await assert.rejects(startBridge(4096), /Invalid saved trigger/);
    assert.deepEqual(JSON.parse(await readFile(sceneFile, 'utf8')), saved);
    saved.behaviors.trigger.pop();
    await writeFile(sceneFile, JSON.stringify(saved));
    base = await startBridge(4096);
    assert.deepEqual((await call('trigger.list')).result.map(row => row.id), [retained]);
    assert.deepEqual((await call('trigger.get', { id: retained })).result.definition.actions, [showBox]);
    await call('scene.clear');
    assert.deepEqual((await call('trigger.list')).result, []);
  });

  await t.test('timer definitions and triggers persist while viewer timers execute locally', async () => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const box = await run('scene.create', { type: 'box', name: 'Timer target' });
    assert.equal((await call('trigger.create', {
      source: { type: 'timer', timer: 'missing' },
      actions: [{ type: 'entity.setVisible', target: box.id, value: false }],
    })).error.code, 'OBJECT_NOT_FOUND');
    const timer = await run('timer.create', { name: 'Startup', delay: 0, autoStart: true });
    const trigger = await run('trigger.create', {
      source: { type: 'timer', timer: timer.id },
      actions: [{ type: 'entity.setVisible', target: box.id, value: false }],
    });
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual(await run('timer.get', { id: timer.id }), timer);
    assert.deepEqual(await run('trigger.get', { id: trigger.id }), trigger);
    assert.equal((await call('timer.inspect', { id: timer.id })).error.code, 'DISCONNECTED');
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const scene = new Scene();
      const render = createSceneRenderer(scene);
      const registry = createRegistry();
      render.registerBehaviors(registry);
      await render(JSON.parse((await once(socket, 'message'))[0]));
      const mesh = scene.getObjectByName('Timer target');
      assert.equal(mesh.visible, true);
      render.tick();
      assert.equal(mesh.visible, false);
      socket.on('message', async data => {
        const message = JSON.parse(data);
        if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
        else await render(message);
      });
      assert.equal((await run('timer.inspect', { id: timer.id })).expirations, 1);
      await run('action.execute', { actions: [{ type: 'timer.create', target: 'ephemeral', delay: 100 }] });
      assert.equal((await run('timer.inspect', { id: 'ephemeral', scope: 'temporary' })).running, true);
      assert.deepEqual(await run('timer.list'), [timer]);
      await run('timer.delete', { id: timer.id });
      assert.equal((await call('trigger.get', { id: trigger.id })).error.code, 'OBJECT_NOT_FOUND');
      await run('scene.clear');
      assert.equal((await call('timer.inspect', { id: 'ephemeral', scope: 'temporary' })).error.code, 'OBJECT_NOT_FOUND');
    } finally {
      socket.terminate();
    }
  });

  await t.test('scene state persists and runtime queries use the connected viewer', async () => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const score = { key: 'score', initial: 100 };
    const bonus = { key: 'bonus', initial: 50 };
    const source = { type: 'manual' };
    const actions = [
      { type: 'state.add', key: 'score', operand: { state: 'bonus' } },
      { type: 'state.multiply', key: 'score', operand: { literal: 2 } },
    ];
    await run('state.create', score);
    await run('state.create', bonus);
    assert.equal((await call('state.create', score)).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('state.update', { key: 'score', initial: false })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('trigger.create', { source, actions: [
      { type: 'state.add', key: 'score', operand: { state: 'unknown' } },
    ] })).error.code, 'OBJECT_NOT_FOUND');
    assert.equal((await call('trigger.create', { source, actions: [
      { type: 'state.toggle', key: 'score' },
    ] })).error.code, 'INVALID_PARAMETERS');
    const trigger = await run('trigger.create', { source, actions });
    const randomAction = { type: 'state.set', key: 'score', operand: { ref: 'random', seed: 0, range: [0, 10] } };
    const randomTrigger = await run('trigger.create', { source, actions: [randomAction] });
    const condition = { op: 'gte', left: { state: 'score' }, right: { state: 'bonus' } };
    const flow = { type: 'flow.if', condition, then: [{ type: 'state.reset', key: 'score' }], else: [randomAction] };
    const guarded = await run('trigger.create', { source, condition, actions: [flow] });
    const badFlow = { ...flow, else: [{ type: 'state.reset', key: 'missing' }] };
    assert.equal((await call('trigger.replace', { id: guarded.id, definition: { source, actions: [badFlow] } })).error.code, 'OBJECT_NOT_FOUND');
    assert.equal((await call('action.execute', { actions: [badFlow] })).error.code, 'OBJECT_NOT_FOUND');
    const badRandom = { ...randomAction, operand: { ref: 'random', range: [5, 5] } };
    assert.equal((await call('trigger.replace', {
      id: randomTrigger.id, definition: { source, actions: [badRandom] },
    })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('action.execute', { actions: [badRandom] })).error.code, 'INVALID_PARAMETERS');
    const blocked = await call('state.delete', { key: 'bonus' });
    assert.equal(blocked.error.code, 'INVALID_PARAMETERS');
    assert.match(blocked.error.message, new RegExp(trigger.id));
    const thresholdSource = { type: 'stateThreshold', key: 'rounds', threshold: 0, direction: 'falling' };
    const thresholdActions = [{ type: 'state.reset', key: 'score' }];
    assert.equal((await call('trigger.create', { source: thresholdSource, actions: thresholdActions })).error.code, 'OBJECT_NOT_FOUND');
    await run('state.create', { key: 'rounds', initial: false });
    assert.equal((await call('trigger.create', { source: thresholdSource, actions: thresholdActions })).error.code, 'INVALID_PARAMETERS');
    await run('state.delete', { key: 'rounds' });
    const rounds = { key: 'rounds', initial: 3 };
    await run('state.create', rounds);
    const threshold = await run('trigger.create', { source: thresholdSource, actions: thresholdActions });
    assert.equal((await call('state.delete', { key: 'rounds' })).error.code, 'INVALID_PARAMETERS');
    const summary = await run('scene.summary');
    assert.deepEqual(summary.state, [{ key: 'score', type: 'number' }, { key: 'bonus', type: 'number' }, { key: 'rounds', type: 'number' }]);
    assert.deepEqual(summary.triggers.find(({ id }) => id === threshold.id).source, thresholdSource);
    assert.deepEqual(summary.triggers.find(({ id }) => id === trigger.id).actions[0].stateKeys, ['score', 'bonus']);
    const dryRun = await run('scene.validateBatch', { operations: [
      { operation: 'state.create', params: { key: 'draft', initial: true } },
      { operation: 'trigger.create', params: { source, actions: [{ type: 'state.toggle', key: 'draft' }] } },
    ] });
    assert.equal(dryRun.valid, true);
    assert.deepEqual(await run('state.list'), [score, bonus, rounds]);

    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual(await run('state.list'), [score, bonus, rounds]);
    assert.deepEqual(await run('trigger.get', { id: trigger.id }), trigger);
    assert.deepEqual(await run('trigger.get', { id: threshold.id }), threshold);
    assert.deepEqual(await run('trigger.get', { id: randomTrigger.id }), randomTrigger);
    assert.deepEqual(await run('trigger.get', { id: guarded.id }), guarded);
    assert.equal((await call('state.inspect', { key: 'score' })).error.code, 'DISCONNECTED');
    assert.equal((await call('state.inspectAll')).error.code, 'DISCONNECTED');

    async function usingViewer(check) {
      const { token } = await (await bootstrap(version)).json();
      const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
      try {
        const render = createSceneRenderer(new Scene());
        const registry = createRegistry();
        render.registerBehaviors(registry);
        await render(JSON.parse((await once(socket, 'message'))[0]));
        let pending = Promise.resolve();
        socket.on('message', data => {
          const message = JSON.parse(data);
          pending = pending.then(async () => {
            if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
            else await render(message);
          });
        });
        await check();
      } finally {
        const closed = once(socket, 'close');
        socket.close();
        await closed;
      }
    }

    const inspect = () => run('state.inspect', { key: 'score' });
    await usingViewer(async () => {
      assert.deepEqual(await inspect(), { source: 'runtime', key: 'score', value: 100 });
      assert.equal((await call('state.inspect', { key: 'unknown' })).error.code, 'OBJECT_NOT_FOUND');
      assert.equal((await run('trigger.invoke', { id: guarded.id })).branches[0].selected, 'then');
      assert.equal((await run('trigger.inspect', { id: guarded.id })).lastCondition.result, true);
      assert.equal((await run('action.execute', { actions: [flow] })).branches[0].selected, 'then');
      assert.equal((await run('trigger.invoke', { id: trigger.id })).completed, 2);
      assert.equal((await inspect()).value, 300);
      assert.deepEqual(await run('state.get', { key: 'score' }), score);
      await run('state.update', { key: 'score', initial: 75 });
      assert.equal((await inspect()).value, 300);
      await run('action.execute', { actions: [{ type: 'state.reset', key: 'score' }] });
      assert.deepEqual(await run('state.inspectAll'), {
        source: 'runtime', entries: [{ key: 'score', value: 75 }, { key: 'bonus', value: 50 }, { key: 'rounds', value: 3 }],
      });
      await run('trigger.invoke', { id: trigger.id });
      assert.equal((await inspect()).value, 250);
      await run('trigger.invoke', { id: randomTrigger.id });
      assert.equal((await inspect()).value, 2.6642920868471265);
      assert.deepEqual((await run('trigger.inspect', { id: randomTrigger.id })).random, [
        { index: 0, path: '/operand', seed: 0, draws: 1, last: 2.6642920868471265 },
      ]);
    });
    await usingViewer(async () => {
      assert.equal((await inspect()).value, 75);
      await run('trigger.delete', { id: trigger.id });
      assert.equal((await call('state.delete', { key: 'bonus' })).error.code, 'INVALID_PARAMETERS');
      await run('trigger.delete', { id: guarded.id });
      await run('state.delete', { key: 'bonus' });
      assert.equal((await call('state.inspect', { key: 'bonus' })).error.code, 'OBJECT_NOT_FOUND');
      await run('scene.clear');
      assert.deepEqual(await run('state.list'), []);
      assert.deepEqual(await run('state.inspectAll'), { source: 'runtime', entries: [] });
    });
  });

  await t.test('scene locomotion persists and the viewer routes thumbstick input independently', async () => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const defaults = { walking: { enabled: true, speed: 5 }, turning: { enabled: true, speed: 90 } };
    assert.deepEqual(await run('scene.getLocomotion'), defaults);
    assert.equal((await call('input.getThumbsticks')).error.code, 'DISCONNECTED');
    const locomotion = { walking: { enabled: false, speed: 5 }, turning: { enabled: true, speed: 60 } };
    assert.deepEqual(await run('scene.setLocomotion', {
      locomotion: { walking: { enabled: false }, turning: { speed: 60 } },
    }), locomotion);
    assert.equal((await call('scene.setLocomotion', { locomotion: { walking: { speed: 0 } } })).error.code,
      'INVALID_PARAMETERS');
    const spawn = [3, 2.48, -4.5];
    const authored = { ...locomotion, spawn };
    assert.deepEqual(await run('scene.setLocomotion', { locomotion: { spawn } }), authored);
    assert.equal((await call('scene.setLocomotion', { locomotion: { spawn: [3, -4.5] } })).error.code,
      'INVALID_PARAMETERS');
    assert.deepEqual(await run('scene.setLocomotion', { locomotion: { spawn: null } }), locomotion);
    assert.deepEqual(await run('scene.setLocomotion', { locomotion: { spawn } }), authored);
    const box = await run('scene.create', { type: 'box', name: 'Stick target' });
    for (const event of ['enter', 'exit']) {
      await run('trigger.create', {
        source: { type: 'thumbstick', hand: 'left', direction: 'right', event },
        actions: [{ type: 'entity.setVisible', target: box.id, value: event === 'exit' }],
      });
    }
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual(await run('scene.getLocomotion'), authored);
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    try {
      const scene = new Scene();
      const registry = createRegistry();
      let applied;
      const render = createSceneRenderer(scene, undefined, { setLocomotion(value) { applied = value; } });
      render.registerBehaviors(registry);
      const input = createControllerInput(registry, () => {}, render.controllerEvents);
      await render(JSON.parse((await once(socket, 'message'))[0]));
      assert.deepEqual(applied, authored);
      let pending = Promise.resolve();
      socket.on('message', data => {
        const message = JSON.parse(data);
        pending = pending.then(async () => {
          if (message.requestId) socket.send(JSON.stringify(await registry.dispatch(message)));
          else await render(message);
        });
      });
      const mesh = scene.getObjectByName('Stick target');
      const source = { handedness: 'left', gamepad: { mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: [] } };
      const sample = () => render.tick(undefined, input.sample([source]).events);
      sample();
      source.gamepad.axes[2] = 1;
      sample();
      assert.equal(mesh.visible, false);
      assert.deepEqual(await run('input.getThumbsticks'), {
        left: { available: true, x: 1, y: 0, pressed: false }, right: { available: false },
      });
      await run('input.setMode', { mode: 'admin' });
      assert.equal(mesh.visible, true);
      const restored = new Promise(resolve => {
        socket.on('message', data => {
          if (JSON.parse(data).type === 'scene.locomotion') resolve(pending);
        });
      });
      await run('scene.setLocomotion', { locomotion: null });
      await restored;
      assert.deepEqual(applied, defaults);
      await run('scene.clear');
    } finally {
      const closed = once(socket, 'close');
      socket.close();
      await closed;
    }
  });

  await t.test('saved paths and synchronized followers share geometry through playback and restart', async t => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const path = {
      points: [[0, 0, 0], [5, 0, 0], [5, 0, -5], [0, 0, -5]],
      closed: true, interpolation: 'catmull-rom',
    };
    const route = await run('path.create', { name: 'Loop', path });
    assert.deepEqual(await run('path.list'), [route]);
    assert.equal((await call('path.create', { name: 'Loop', path })).error.code, 'INVALID_PARAMETERS');
    const names = ['Lead', 'First follower', 'Second follower'];
    const entities = [];
    for (const name of names) entities.push(await run('scene.create', { type: 'box', name }));
    const followerParams = {
      pathId: route.id, loop: 'repeat',
      motion: { mode: 'distance-time', units: 'normalized', keyframes: [
        { time: 0, distance: 0 }, { time: 4, distance: 0.25 }, { time: 6, distance: 0.25 },
        { time: 12, distance: 1 },
      ] },
      followers: entities.map(({ id }, index) => ({
        targetId: id, distanceOffset: -index, orientation: { mode: index === 1 ? 'upright' : 'tangent' },
      })),
    };
    assert.equal((await call('animation.create', {
      ...followerParams, followers: [followerParams.followers[0], followerParams.followers[0]],
    })).error.code, 'INVALID_PARAMETERS');
    assert.deepEqual(await run('animation.list'), []);
    const { id: player, tracks } = await run('animation.create', followerParams);
    assert.equal(tracks.length, 3);
    assert.equal((await call('path.delete', { id: route.id })).error.code, 'INVALID_PARAMETERS');

    const independent = await run('scene.create', { type: 'box', name: 'Independent' });
    const independentTrack = await run('animation.create', {
      targetId: independent.id, property: 'position', pathId: route.id, motion: { mode: 'constant-speed', speed: 2 },
    });
    assert.equal(independentTrack.length, route.length);
    const rendered = new Scene();
    const render = createSceneRenderer(rendered);
    const viewer = createRegistry();
    render.registerBehaviors(viewer);
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const snapshot = JSON.parse((await once(socket, 'message'))[0]);
    assert.deepEqual(snapshot.paths, { [route.id]: path });
    assert.ok(snapshot.animations.every(track => !Object.hasOwn(track, 'path')));
    await render(snapshot);
    let applied = Promise.resolve();
    socket.on('message', data => {
      const message = JSON.parse(data);
      if (message.type !== 'scene.playback') return;
      applied = applied.then(() => render(message));
    });

    async function checkPositions(leadDistance) {
      const { samples } = await run('path.sample', {
        id: route.id, distances: entities.map((_, index) => leadDistance - index),
      });
      for (const [index, entity] of entities.entries()) {
        const { world } = await run('scene.getTransform', { id: entity.id });
        const expected = new Vector3(...samples[index].position);
        assert.ok(new Vector3(...world.evaluated.position).distanceTo(expected) < 1e-6);
        const mesh = rendered.getObjectByName(names[index]);
        assert.ok(mesh.position.distanceTo(expected) < 1e-6);
        const facing = new Vector3(0, 0, -1).applyQuaternion(mesh.quaternion);
        assert.ok(facing.dot(new Vector3(...samples[index].tangent)) > 0.999999);
      }
    }
    async function seek(time, selector = { id: player }) {
      const updated = once(socket, 'message');
      const result = await run('animation.seek', { ...selector, time });
      await updated;
      await applied;
      assert.deepEqual(result.map(track => track.playback.time), [time, time, time]);
    }
    await seek(5, { id: tracks[1].id });
    await checkPositions(route.length / 4);
    await seek(6);
    await checkPositions(route.length / 4);
    await seek(9);
    await checkPositions(route.length * 0.625);
    await seek(12);
    await checkPositions(route.length);
    await seek(0);
    await checkPositions(0);

    const action = await viewer.dispatch({
      requestId: 'test', operation: 'action.execute',
      params: { actions: [{ type: 'animation.seek', target: tracks[2].id, time: 5 }] },
    });
    assert.equal(action.success, true, JSON.stringify(action.error));
    render.tick(performance.now());
    const dwell = await run('path.sample', { id: route.id, distances: [route.length / 4, route.length / 4 - 1, route.length / 4 - 2] });
    for (const [index, name] of names.entries()) {
      assert.ok(rendered.getObjectByName(name).position.distanceTo(new Vector3(...dwell.samples[index].position)) < 1e-6);
    }
    const playing = await run('animation.play', { id: player });
    assert.equal(playing.length, 3);
    assert.ok(playing.every(track => track.playback.status === 'playing' && track.playback.time === playing[0].playback.time));
    const paused = await run('animation.pause', { targetId: entities[1].id });
    assert.ok(paused.every(track => track.playback.status === 'paused' && track.playback.time === paused[0].playback.time));
    const resumed = await run('animation.resume', { id: player });
    assert.ok(resumed.every(track => track.playback.status === 'playing'));

    socket.terminate();
    await stopBridge();
    const saved = JSON.parse(await readFile(join(checkout, 'scene-data', 'scene.json'), 'utf8'));
    assert.equal(saved.paths.length, 1);
    assert.equal(saved.animations.length, 2);
    assert.deepEqual(saved.animations.map(player => player.channels.length), [3, 1]);
    assert.ok(saved.animations.flatMap(player => player.channels).every(track => track.pathId === route.id && !Object.hasOwn(track, 'path')));
    base = await startBridge(4096);
    assert.deepEqual(await run('path.get', { id: route.id }), route);
    const restored = await run('animation.pause', { id: player });
    assert.deepEqual(restored.map(track => track.id), tracks.map(track => track.id));
    assert.ok(restored.every(track => track.playback.time === restored[0].playback.time));
    assert.equal((await run('animation.get', { id: independentTrack.id })).pathId, route.id);
    await run('animation.delete', { id: player });
    await run('animation.delete', { id: independentTrack.id });
    await run('path.delete', { id: route.id });
    assert.deepEqual(await run('path.list'), []);
    await run('scene.clear');
  });

  await t.test('VRBM vertex colors render on standalone and instanced meshes after restart', async t => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const upload = body => fetch(base + '/mesh/uploads', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body,
    });
    const source = archBytes(1, true, true);
    for (const value of [-0.01, 1.01, NaN]) {
      const invalid = Buffer.from(source);
      invalid.writeFloatLE(value, 16 + 32 * source.readUInt32LE(8));
      const response = await upload(invalid);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, 'INVALID_MESH');
    }
    const truncated = await upload(source.subarray(0, -1));
    assert.equal(truncated.status, 400);
    const colored = await upload(source);
    assert.equal(colored.status, 200);
    const { result: asset } = await colored.json();
    assert.equal(asset.hasColors, true);
    assert.equal(asset.hasUvs, true);
    assert.equal(asset.hasNormals, true);
    const { result: plain } = await (await upload(archBytes(1))).json();
    assert.equal(plain.hasColors, false);

    const mesh = await run('scene.create', { type: 'mesh', name: 'Colored arch', meshId: asset.meshId });
    const collection = await run('instances.create', {
      name: 'Colored collection', meshId: asset.meshId, instances: [{}, { position: [3, 0, 0] }],
    });
    await stopBridge();
    const legacyMetadata = join(checkout, 'scene-data', 'meshes', plain.meshId, 'mesh.json');
    const { hasColors, ...legacy } = JSON.parse(await readFile(legacyMetadata, 'utf8'));
    assert.equal(hasColors, false);
    await writeFile(legacyMetadata, JSON.stringify(legacy));
    base = await startBridge(4096);
    const assets = await run('mesh.list');
    assert.deepEqual(assets.find(({ meshId }) => meshId === asset.meshId), asset);
    assert.deepEqual(assets.find(({ meshId }) => meshId === plain.meshId), plain);
    const download = await fetch(base + '/mesh/uploads/' + asset.meshId);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), source);

    const nativeFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (url, options) => nativeFetch(new URL(url, base), options));
    const scene = new Scene();
    const render = createSceneRenderer(scene);
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const [snapshot, header, bytes] = await new Promise(resolve => {
      const messages = [];
      socket.on('message', (data, binary) => {
        messages.push(binary ? data : JSON.parse(data));
        if (messages.length === 3) resolve(messages);
      });
    });
    assert.equal(await render(snapshot), 0);
    assert.equal(header.id, collection.id);
    assert.equal(await render({ ...header, instances: bytes }), 0);
    const standalone = scene.getObjectByName(mesh.name);
    const instances = scene.getObjectByName(collection.name);
    assert.equal(instances.isInstancedMesh, true);
    assert.equal(instances.count, 2);
    assert.equal(instances.geometry, standalone.geometry);
    assert.equal(instances.geometry.groups.length, 0);
    assert.equal(instances.material.vertexColors, true);
    assert.equal(standalone.material.vertexColors, true);
    assert.equal(standalone.material.color.getHex(), 0xffffff);
    assert.deepEqual([...standalone.geometry.getAttribute('color').array.slice(0, 21)], [
      0.5, 0, 0, 0.5, 0, 0, 0.5, 0, 0,
      0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0,
      0, 0, 0.5,
    ]);

    for (const { id, meshId } of [mesh, collection]) {
      const original = id === mesh.id ? standalone : instances;
      const revision = await run('scene.update', { id, meshId: plain.meshId });
      const material = original.material;
      const before = material.version;
      assert.equal(await render({ type: 'scene.upsert', object: revision }), 0);
      assert.equal(material.vertexColors, false);
      assert.equal(original.geometry.hasAttribute('color'), false);
      assert.ok(material.version > before);
      const restored = await run('scene.update', { id, meshId });
      assert.equal(await render({ type: 'scene.upsert', object: restored }), 0);
      assert.equal(material.vertexColors, true);
    }
    await run('scene.clear');
  });

  await t.test('material color tracks step, fade, compose and survive restart', async t => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const lens = await run('scene.create', { type: 'sphere', name: 'Signal lens', material: { color: '#112233' } });
    const group = await run('group.create', { label: 'Signal group' });
    const colorParams = {
      targetId: lens.id, property: 'color', easing: 'step',
      keyframes: [{ time: 0, value: '#FF0000' }, { time: 2, value: '#00ff00' }, { time: 4, value: '#00ff00' }],
    };
    for (const changes of [
      { targetId: group.id }, { space: 'world' },
      { keyframes: [{ time: 0, value: 'red' }, { time: 2, value: '#00ff00' }] },
      { keyframes: [{ time: 0, value: [1, 0, 0] }, { time: 2, value: [0, 1, 0] }] },
    ]) {
      const rejected = await call('animation.create', { ...colorParams, ...changes });
      assert.equal(rejected.error.code, 'INVALID_PARAMETERS');
    }
    const color = await run('animation.create', colorParams);
    assert.equal(color.keyframes[0].value, '#ff0000');
    assert.equal((await call('animation.create', colorParams)).error.code, 'INVALID_PARAMETERS');
    for (const [property, values] of [
      ['position', [[0, 0, 0], [2, 0, 0]]],
      ['rotation', [[0, 0, 0, 1], [0, 1, 0, 0]]],
      ['scale', [[1, 1, 1], [2, 2, 2]]],
    ]) {
      await run('animation.create', {
        targetId: lens.id, property, keyframes: values.map((value, index) => ({ time: index * 4, value })),
      });
    }
    await stopBridge();
    base = await startBridge(4096);
    assert.equal((await run('animation.list', { targetId: lens.id })).length, 4);
    assert.deepEqual(await run('animation.get', { id: color.id }), color);

    const rendered = new Scene();
    const render = createSceneRenderer(rendered);
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    await render(JSON.parse((await once(socket, 'message'))[0]));
    const mesh = rendered.getObjectByName(lens.name);
    async function change(operation, params) {
      const published = once(socket, 'message');
      await run(operation, params);
      await render(JSON.parse((await published)[0]));
    }
    assert.equal(mesh.material.color.getHex(), 0xff0000);
    await change('animation.seek', { id: color.id, time: 1.999 });
    assert.equal(mesh.material.color.getHex(), 0xff0000);
    await change('animation.seek', { targetId: lens.id, time: 2 });
    assert.equal(mesh.material.color.getHex(), 0x00ff00);
    assert.equal(mesh.position.x, lens.position[0] + 1);
    assert.equal(mesh.scale.x, 1.5);

    await change('animation.update', { id: color.id, easing: 'linear' });
    await change('animation.seek', { id: color.id, time: 1 });
    assert.ok(mesh.material.color.equals(new Color(0.5, 0.5, 0)));
    await change('scene.update', { id: lens.id, material: { color: '#224466' } });
    assert.ok(mesh.material.color.equals(new Color(0.5, 0.5, 0)));
    assert.equal((await run('scene.get', { id: lens.id })).material.color, '#224466');
    await change('animation.delete', { id: color.id });
    assert.equal(mesh.material.color.getHex(), 0x224466);
    assert.equal(mesh.position.x, lens.position[0] + 1);
    await run('scene.clear');
  });

  await t.test('scene authoring dry runs validate dependencies and leave the active scene untouched', async t => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    const existing = await run('group.create', { label: 'Existing' });
    const file = join(checkout, 'scene-data', 'scene.json');
    const before = await readFile(file);
    const { token } = await (await bootstrap(version)).json();
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
    t.after(() => socket.terminate());
    const snapshot = JSON.parse((await once(socket, 'message'))[0]);
    assert.deepEqual(snapshot.objects, [existing]);
    const notifications = [];
    socket.on('message', data => notifications.push(JSON.parse(data)));
    const operations = [
      { operation: 'scene.create', as: 'lens', params: { type: 'sphere', name: 'Signal lens' } },
      { operation: 'group.create', params: { label: 'Signal', children: [{ $ref: 'lens' }] } },
      { operation: 'animation.create', params: {
        targetId: { $ref: 'lens' }, property: 'color',
        keyframes: [{ time: 0, value: '#ff0000' }, { time: 1, value: '#00ff00' }],
      } },
    ];
    const valid = await run('scene.validateBatch', { operations });
    assert.deepEqual(valid, { valid: true, results: operations.map(({ operation }, index) => ({
      operation, index, success: true,
    })) });
    const result = await run('scene.validateBatch', { operations: [
      ...operations,
      { operation: 'scene.create', as: 'missing', params: { type: 'mesh', meshId: '0'.repeat(64) } },
      { operation: 'group.create', params: { label: 'Signal' } },
      { operation: 'scene.update', params: { id: { $ref: 'missing' }, visible: false } },
      { operation: 'scene.create', as: 'lens', params: { type: 'box' } },
      { operation: 'animation.create', params: {
        targetId: { $ref: 'lens' }, property: 'color',
        keyframes: [{ time: 0, value: '#000000' }, { time: 1, value: '#ffffff' }],
      } },
      { operation: 'scene.delete', params: { cascade: true, id: 'Existing' } },
      { operation: 'group.create', params: { label: 'Existing' } },
      { operation: 'input.setMode', params: { mode: 'admin' } },
      { operation: 'scene.validateBatch', params: { operations } },
      { operation: 'scene.update', params: { id: { $ref: 'lens', extra: true }, visible: false } },
    ] });
    assert.equal(result.valid, false);
    assert.deepEqual(result.results.map(row => row.index), Array.from({ length: 13 }, (_, index) => index));
    assert.deepEqual(result.results.map(row => row.error?.code ?? true), [
      true, true, true, 'MESH_NOT_FOUND', 'INVALID_PARAMETERS', 'UNRESOLVED_ALIAS',
      'INVALID_PARAMETERS', 'INVALID_PARAMETERS', true, true,
      'UNSUPPORTED_BATCH_OPERATION', 'UNSUPPORTED_BATCH_OPERATION', 'INVALID_PARAMETERS',
    ]);
    assert.deepEqual(await run('scene.list'), [existing]);
    assert.deepEqual(await run('animation.list'), []);
    assert.deepEqual(await readFile(file), before);

    const changed = once(socket, 'message');
    const created = await run('scene.create', { type: 'box' });
    await changed;
    assert.equal(Number(created.id.split('-').at(-1)), Number(existing.id.split('-').at(-1)) + 1);
    assert.deepEqual(notifications, [{ type: 'scene.upsert', object: created }]);
    await run('scene.clear');
  });
  await t.test('sound catalog, dependency protection and original bytes survive restart', async () => {
    const path = join(checkout, 'tone.wav');
    const params = { name: 'Bell', path };
    await writeFile(path, Buffer.from('invalid'));
    assert.equal((await call('sound.upload', params)).error.code, 'INVALID_SOUND');
    await writeFile(path, tone());
    const { result: clip } = await call('sound.upload', params);
    assert.equal(clip.duration, 1);
    const { soundId } = clip;
    assert.equal((await call('sound.upload', { ...params, name: 'BELL' })).error.code, 'SOUND_NAME_EXISTS');
    await writeFile(path, silentMp3());
    const mp3 = (await call('sound.upload', { path, name: 'Silence' })).result;
    assert.equal(mp3.mimeType, 'audio/mpeg');
    await rm(path);
    const trigger = (await call('trigger.create', {
      source: { type: 'manual' }, actions: [{ type: 'sound.play', soundId }],
    })).result;
    await stopBridge();
    base = await startBridge(4096);
    assert.deepEqual((await call('sound.list')).result, [clip, mp3]);
    assert.equal((await call('sound.delete', { soundId })).error.code, 'SOUND_IN_USE');
    const url = base + '/sounds/' + soundId;
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.com' } })).status, 403);
    const response = await fetch(url);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), tone());
    await call('trigger.delete', { id: trigger.id });
    assert.equal((await call('sound.delete', { soundId })).success, true);
    assert.equal((await fetch(url)).status, 404);
    await call('sound.delete', { soundId: mp3.soundId });
    assert.deepEqual((await call('sound.list')).result, []);
  });

  await t.test('GLB export and native reimport work offline and survive restart', async () => {
    const run = async (operation, params) => {
      const reply = await call(operation, params);
      assert.equal(reply.success, true, JSON.stringify(reply.error));
      return reply.result;
    };
    assert.deepEqual(await state(), { connected: false });
    const fixturePng = join(checkout, 'export-texture.png');
    await writeFile(fixturePng, woodPng);
    const texture = await run('texture.upload', { name: 'GLB export texture', path: fixturePng });
    const outer = await run('group.create', {
      label: 'Export outer', position: [2, 3, -4], scale: 2,
      rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
    });
    const inner = await run('group.create', {
      label: 'Export inner', position: [1, 0, 0], parent: { kind: 'group', id: outer.id, orientationInheritance: 'none' },
    });
    const child = await run('scene.create', {
      name: 'Export child', type: 'box', geometry: { width: 2, height: 1, depth: 0.5 },
      position: [1, 2, 3], scale: [1, 2, 3], parent: { kind: 'group', id: inner.id },
    });
    await run('animation.create', {
      targetId: child.id, property: 'position', keyframes: [{ time: 0, value: [10, 0, 0] }, { time: 1, value: [20, 0, 0] }],
    });
    await run('animation.create', {
      name: 'Walk and turn', times: [0, 1, 2],
      route: { targetId: outer.id, path: { points: [[2, 3, -4], [2, 3, -6]],
        closed: false, interpolation: 'linear' }, motion: { mode: 'constant-speed', speed: 1 },
        orientation: { mode: 'upright' } },
      channels: [{ targetId: child.id, property: 'rotation', axis: [0, 1, 0], values: [0, 1, 0],
        phases: [{ mode: 'distance', from: 0, to: 2 }] }],
    });
    const finish = await run('material.create', {
      material: { color: '#224466', textureId: texture.id, roughness: 0.4, metalness: 0.6, opacity: 0.8,
        emissive: '#ffbf65', emissiveIntensity: 1.5, emissiveUsesTexture: true },
    });
    const panel = await run('scene.create', {
      type: 'plane', name: 'Export panel', position: [-3, 2, 5], materialId: finish.id,
    });
    const sphere = await run('scene.create', { type: 'sphere', name: 'Export sphere' });
    const tracked = await run('scene.create', {
      type: 'box', name: 'Tracked box', parent: { kind: 'reference', reference: 'leftController' },
    });
    const exportDir = join(checkout, 'exports');
    const scenePath = join(checkout, 'scene-data', 'scene.json');
    const saved = await readFile(scenePath);
    async function runExport(filename, ids, animations) {
      const result = await run('scene.exportGlb', { filename, ids, ...(animations ? { animations } : {}) });
      assert.equal(result.path, join(await realpath(exportDir), result.filename));
      const bytes = await readFile(result.path);
      assert.equal(result.sizeBytes, bytes.length);
      assert.equal(bytes.toString('utf8', 0, 4), 'glTF');
      assert.equal(bytes.readUInt32LE(4), 2);
      assert.equal(bytes.readUInt32LE(8), bytes.length);
      const jsonLength = bytes.readUInt32LE(12);
      const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
      const binary = bytes.subarray(28 + jsonLength);
      return { ...result, json, binary, buffer: Uint8Array.from(bytes).buffer };
    }

    assert.equal((await call('scene.exportGlb', { ids: [panel.id] })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scene.exportGlb', { filename: '../outside.glb' })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scene.exportGlb', { filename: 'other.obj' })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scene.exportGlb', { filename: 'empty', ids: [] })).error.code, 'INVALID_PARAMETERS');
    assert.equal((await call('scene.exportGlb', { filename: 'invalid', ids: [panel.id, 'unknown'] })).error.code, 'OBJECT_NOT_FOUND');
    await symlink(join(checkout, 'scene-data'), exportDir, 'dir');
    assert.equal((await call('scene.exportGlb', { filename: 'outside', ids: [panel.id] })).error.code, 'EXPORT_DIRECTORY_UNAVAILABLE');
    await rm(exportDir);
    const none = await call('scene.exportGlb', { filename: 'tracked', ids: [tracked.id] });
    assert.equal(none.error.code, 'NO_EXPORTABLE_GEOMETRY');
    assert.match(none.error.message, /Tracked box.*leftController/);
    assert.deepEqual(await readdir(exportDir), []);

    const solo = await runExport('solo.GLB', [child.id]);
    assert.equal(solo.filename, 'solo.glb');
    assert.equal(solo.meshCount, 1);
    assert.equal(solo.groupCount, 0);
    assert.deepEqual(solo.json.nodes.map(node => node.name), ['Export child']);
    const grouped = await runExport('nested', [child.id, outer.id, inner.id, outer.id]);
    assert.equal(grouped.meshCount, 1);
    assert.equal(grouped.groupCount, 2);
    assert.equal(grouped.json.animations, undefined);
    const loader = new GLTFLoader();
    const groupedScene = (await loader.parseAsync(grouped.buffer, '')).scene;
    const loadedChild = groupedScene.getObjectByName('Export_child');
    assert.equal(loadedChild.parent.name, 'Export_inner');
    assert.equal(loadedChild.parent.parent.name, 'Export_outer');
    const soloScene = (await loader.parseAsync(solo.buffer, '')).scene;
    const soloChild = soloScene.getObjectByName('Export_child');
    const expected = new Vector3(6, 7, 2);
    assert.ok(loadedChild.getWorldPosition(new Vector3()).distanceTo(expected) < 1e-6);
    assert.ok(soloChild.getWorldPosition(new Vector3()).distanceTo(expected) < 1e-6);
    assert.ok(soloChild.getWorldScale(new Vector3()).distanceTo(new Vector3(2, 4, 6)) < 1e-6);
    assert.equal(soloChild.geometry.getAttribute('normal').count, 24);

    for (const [mode, expectedZ] of [['baked', -5], ['in-place', -4]]) {
      const animated = await runExport(mode, [outer.id], mode);
      assert.equal(animated.animationCount, 2);
      const { scene: model, animations } = await loader.parseAsync(animated.buffer, '');
      const action = animations.find(clip => clip.name === 'Walk and turn');
      assert.equal(action.duration, 2);
      const mixer = new AnimationMixer(model);
      mixer.clipAction(action).play();
      mixer.setTime(1);
      assert.ok(Math.abs(model.getObjectByName('Export_outer').position.z - expectedZ) < 1e-6);
      const rotation = model.getObjectByName('Export_child').quaternion;
      assert.ok(rotation.clone().normalize().angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1)) < 1e-6);
    }

    const independent = await runExport('independent', [panel.id, sphere.id]);
    assert.equal(independent.meshCount, 2);
    assert.equal(independent.groupCount, 0);
    const material = independent.json.materials.find(candidate => candidate.alphaMode === 'BLEND');
    const pbr = material.pbrMetallicRoughness;
    assert.equal(material.doubleSided, true);
    assert.equal(pbr.roughnessFactor, 0.4);
    assert.equal(pbr.metallicFactor, 0.6);
    assert.equal(pbr.baseColorFactor[3], 0.8);
    assert.ok(new Color().fromArray(pbr.baseColorFactor).equals(new Color('#224466')));
    assert.ok(new Color().fromArray(material.emissiveFactor).equals(new Color('#ffbf65')));
    assert.equal(material.extensions.KHR_materials_emissive_strength.emissiveStrength, 1.5);
    assert.equal(material.emissiveTexture.index, pbr.baseColorTexture.index);
    const image = independent.json.images[independent.json.textures[pbr.baseColorTexture.index].source];
    assert.equal(image.mimeType, 'image/png');
    const view = independent.json.bufferViews[image.bufferView];
    assert.deepEqual(independent.binary.subarray(view.byteOffset, view.byteOffset + woodPng.length), woodPng);
    assert.equal(image.uri, undefined);
    const panelNode = independent.json.nodes.find(node => node.name === 'Export panel');
    const uvAccessor = independent.json.accessors[independent.json.meshes[panelNode.mesh].primitives[0].attributes.TEXCOORD_0];
    const uvView = independent.json.bufferViews[uvAccessor.bufferView];
    assert.equal(independent.binary.readFloatLE(uvView.byteOffset + (uvAccessor.byteOffset ?? 0) + 4), 0);

    const whole = await runExport('whole scene');
    assert.equal(whole.meshCount, 3);
    assert.equal(whole.groupCount, 2);
    assert.match(whole.warnings.join(' '), /Tracked box.*leftController/);
    await rm(join(checkout, 'scene-data', 'textures', texture.id, 'image'));
    const fallback = await runExport('fallback', [panel.id]);
    assert.equal(fallback.meshCount, 1);
    assert.match(fallback.warnings.join(' '), /Export panel.*Texture.*omitted/);
    assert.equal(fallback.json.images, undefined);
    assert.equal(fallback.json.materials[0].pbrMetallicRoughness.baseColorFactor[3], 0.8);
    const claims = await Promise.all(Array.from({ length: 2 }, () =>
      call('scene.exportGlb', { filename: 'same', ids: [child.id] })));
    assert.deepEqual(claims.map(reply => reply.error?.code ?? 'OK').sort(), ['EXPORT_EXISTS', 'OK']);
    assert.equal((await call('scene.exportGlb', { filename: 'solo' })).error.code, 'EXPORT_EXISTS');
    assert.deepEqual(await readFile(join(exportDir, 'solo.glb')), Buffer.from(solo.buffer));
    assert.deepEqual((await readdir(exportDir)).sort(), [
      'baked.glb', 'fallback.glb', 'in-place.glb', 'independent.glb', 'nested.glb', 'same.glb', 'solo.glb', 'whole scene.glb',
    ]);
    assert.deepEqual(await readFile(scenePath), saved);
    assert.deepEqual(await state(), { connected: false });

    const invalidSource = await call('model.import', { mode: 'editable', path: fixturePng });
    assert.equal(invalidSource.error.code, 'INVALID_GLB');
    const imported = await run('model.import', { mode: 'editable', path: join(exportDir, 'in-place.glb'), label: 'Imported walk', clip: 1 });
    assert.equal(imported.clips.length, 2);
    assert.equal(imported.clips[1].name, 'Walk and turn');
    assert.equal(Object.keys(imported.nodes).length, 3);
    const duplicate = await call('model.import', { mode: 'editable', path: join(exportDir, 'in-place.glb'), label: 'Imported walk' });
    assert.equal(duplicate.success, false);
    const meshCount = (await run('mesh.list')).length;
    const reused = await run('model.import', { mode: 'editable', path: join(exportDir, 'in-place.glb'), label: 'Another walk', clip: null });
    assert.equal(reused.clipId, undefined);
    assert.equal((await run('mesh.list')).length, meshCount);
    const textured = await run('model.import', { mode: 'editable', path: join(exportDir, 'independent.glb'), label: 'Imported props' });
    const props = await Promise.all(Object.values(textured.nodes).map(id => run('scene.get', { id })));
    const texturedMesh = props.find(object => object.material?.textureId);
    assert.equal(texturedMesh.material.color, '#224466');
    assert.equal(texturedMesh.material.emissive, '#ffbf65');
    assert.equal(texturedMesh.material.emissiveIntensity, 1.5);
    assert.equal(texturedMesh.material.emissiveUsesTexture, true);
    assert.ok(texturedMesh.meshId);
    assert.deepEqual(await readFile(join(checkout, 'scene-data', 'textures', texturedMesh.material.textureId, 'image')), woodPng);
    await rm(join(exportDir, 'in-place.glb'));
    await stopBridge();
    base = await startBridge(4096);
    await run('animation.pause', { id: imported.clipId });
    await run('animation.seek', { id: imported.clipId, time: 1 });
    const clip = await run('clip.get', { id: imported.clips[1].id });
    const targetId = imported.nodes[clip.clip.channels[0].targetId];
    const pose = await run('scene.getTransform', { id: targetId });
    assert.ok(new Quaternion().fromArray(pose.evaluated.rotation).normalize()
      .angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1)) < 1e-6);
    assert.ok(!(await readdir(join(checkout, 'scene-data'))).some(file => file.endsWith('.glb')));
  });

});

test('Recast assets and discovered static routes survive a bridge restart', async t => {
  const fixture = await bridgeFixture(t);
  let base = await fixture.startBridge(16384);
  async function run(operation, params) {
    const result = await (await fetch(base + '/execute', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, params }),
    })).json();
    assert.equal(result.success, true, JSON.stringify(result.error));
    return result.result;
  }
  const { operations } = await run('api.describe', { namespace: 'navigation' });
  const bake = operations.find(o => o.name === 'navigation.bake');
  const settings = { name: 'Gallery', resolution: 0.2, bounds: { min: [-5,-1,-5], max: [5,3,5] },
    profiles: [{ id: 'walker', radius: 0.25, height: 1, step: 0.2, slope: 30 }] };
  assert.equal(invalid({ settings }, bake.parameters), null);
  const map = await run(bake.name, { settings });
  assert.equal(invalid(map, bake.response), null);
  const path = '/surfaces/' + map.definition.hash;
  const bytes = await (await fetch(base + path)).arrayBuffer();
  assert.equal(bytes.byteLength, map.definition.bytes);
  await fixture.stopBridge();
  base = await fixture.startBridge(16384);
  assert.deepEqual(await (await fetch(base + path)).arrayBuffer(), bytes);
  const query = { mapId: map.id, profile: 'walker', start: [-3,0,0], destination: [3,0,0] };
  const route = await run('navigation.findPath', query);
  assert.equal(route.found, true);
  assert.equal(invalid(route, operations.find(o => o.name === 'navigation.findPath').response), null);
  await run('navigation.deleteMap', { id: map.id });
  assert.equal((await fetch(base + path)).status, 404);
});

test('persistent shadow assets, dependencies and atomic replacement through HTTP', async t => {
  const { checkout, startBridge, stopBridge } = await bridgeFixture(t);
  let base = await startBridge(65536);
  async function call(operation, params = {}, success = true) {
    const reply = await (await fetch(base + '/execute', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, params }),
    })).json();
    assert.equal(reply.success, success, JSON.stringify(reply));
    return reply.result;
  }
  const lightId = 'object-2';
  const box = await call('scene.create', { type: 'box', castShadow: true, position: [0,0,0] });
  const receiver = await call('scene.create', { type: 'sphere', receiveShadow: true });
  const settings = { lightId, maxDistance: 5, resolution: 64, casterIds: [box.id] };
  const first = await call('shadow.bake', settings);
  assert.equal(first.assigned, false);
  const bytes = Buffer.from(await (await fetch(base + '/shadows/' + first.shadowId)).arrayBuffer());
  const path = join(checkout, 'map.bin');
  await writeFile(path, bytes);
  assert.equal((await call('shadow.upload', { path })).shadowId, first.shadowId);
  await writeFile(path, bytes.subarray(1));
  await call('shadow.upload', { path }, false);
  assert.equal((await call('shadow.list')).length, 1);
  const bake = () => call('shadow.bake', { ...settings, assign: true });
  assert.equal((await bake()).shadowId, first.shadowId);
  const inspect = () => call('shadow.inspect', { lightId, details: true });
  assert.deepEqual((await inspect()).dependencies, [box.id]);
  await stopBridge();
  base = await startBridge(65536);
  assert.equal((await inspect()).freshness, 'current');
  await call('scene.update', { id: receiver.id, position: [0,1,0], castShadow: true });
  assert.equal((await inspect()).freshness, 'current');
  await call('scene.update', { id: box.id, position: [1,0,0] });
  assert.equal((await inspect()).freshness, 'stale');
  await call('shadow.bake', { ...settings, casterIds: ['object-999'], assign: true }, false);
  await call('scene.update', { id: lightId, light: { shadow: { mode: 'baked', shadowId: '0'.repeat(64) } } }, false);
  assert.equal((await inspect()).shadowId, first.shadowId);
  assert.notEqual((await bake()).shadowId, first.shadowId);
  await call('scene.update', { id: lightId, position: [7,0,0] });
  assert.equal((await inspect()).compatibility, 'incompatible');
  await call('scene.update', { id: lightId, light: { shadow: null } });
});

test('directional bake planning, locked ancestors, atomic batch, stale selection and safe pruning', async t => {
  const { startBridge } = await bridgeFixture(t);
  const base = await startBridge(65536);
  async function run(operation, params = {}, error) {
    const reply = await (
      await fetch(base + '/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, params }),
      })
    ).json();
    if (error) assert.equal(reply.error?.code, error, JSON.stringify(reply));
    else assert.equal(reply.success, true, JSON.stringify(reply));
    return reply.result;
  }
  const a = 'object-2';
  const { id: b } = await run('scene.create', {
    type: 'light',
    position: [0, 0, 0],
    light: { kind: 'directional', direction: [0, 0, -1], color: '#ffffff', intensity: 2 },
  });
  const { id: parent } = await run('group.create', { label: 'Lights', children: [b], position: [0, 0, 0] });
  const { id: cube } = await run('scene.create', {
    type: 'box',
    position: [2, 0, 0],
    castShadow: true,
    geometry: { width: 2, height: 2, depth: 2 },
  });
  const { id: excluded } = await run('scene.create', {
    type: 'sphere',
    castShadow: true,
    bakeShadow: false,
    position: [9, 0, 0],
  });
  const fit = { resolution: 64, coverage: { mode: 'fit', padding: 1 } };
  const plan = await run('shadow.validateBake', { lightId: b, ...fit });
  assert.equal(plan.valid, true, JSON.stringify(plan));
  assert.equal(plan.maxDistance, 4);
  assert.equal(plan.casterCount, 1);
  assert.equal((await run('shadow.list')).length, 0);
  const clipped = await run('shadow.validateBake', { lightId: b, resolution: 64, maxDistance: 1 });
  assert.deepEqual(clipped.clipped, [cube]);
  const rotate = targetId => ({
    targetId,
    property: 'rotation',
    axis: [0, 1, 0],
    loop: 'repeat',
    keyframes: [
      { time: 0, value: 0 },
      { time: 1, value: 1 },
    ],
  });
  const moving = await run('animation.create', rotate(cube));
  const warning = await run('shadow.validateBake', { lightId: b, ...fit });
  assert.ok(warning.valid && warning.warnings.some(w => w.includes(cube)));
  await run('animation.delete', { id: moving.id });
  const track = await run('animation.create', rotate(parent));
  assert.equal((await run('shadow.validateBake', { lightId: b, ...fit })).valid, false);
  await run('shadow.bakeAll', { ...fit, assign: true }, 'POSITION_OWNED');
  assert.ok(!(await run('scene.get', { id: a })).light.shadow);
  await run('animation.delete', { id: track.id });
  const batch = await run('shadow.bakeAll', { ...fit, assign: true });
  assert.equal(batch.results.length, 2);
  assert.ok(batch.results.every(r => r.assigned));
  await run('animation.create', rotate(parent), 'POSITION_OWNED');
  await run(
    'action.execute',
    { actions: [{ type: 'entity.teleport', target: parent, position: [1, 0, 0] }] },
    'POSITION_OWNED',
  );
  await run('scene.update', { id: excluded, position: [8, 0, 0] });
  assert.equal((await run('shadow.bakeAll', { staleOnly: true })).skipped.length, 2);
  await run('scene.update', { id: parent, position: [1, 0, 0] });
  const changed = await run('shadow.bakeAll', { staleOnly: true, assign: true });
  assert.deepEqual(changed.skipped, [a]);
  assert.equal(changed.results[0].lightId, b);
  const { shadowId } = changed.results[0];
  assert.deepEqual((await run('shadow.usage', { shadowId }))[0].lights, [b]);
  const protectedMap = await run('shadow.delete', { shadowId });
  await run(
    'shadow.delete',
    { shadowId, preview: false, revision: protectedMap.revision },
    'INVALID_PARAMETERS',
  );
  const preview = await run('shadow.prune');
  assert.ok(preview.candidates.length);
  await run('scene.update', { id: b, light: { shadow: null } });
  await run('shadow.prune', { preview: false, revision: preview.revision }, 'INVALID_PARAMETERS');
  await run('animation.create', rotate(parent));
  const single = await run('shadow.delete', { shadowId });
  assert.deepEqual(
    (await run('shadow.delete', { shadowId, preview: false, revision: single.revision })).deleted,
    [shadowId],
  );
  const revision = (await run('shadow.prune')).revision;
  const result = await run('shadow.prune', { preview: false, revision });
  assert.ok(result.deleted.length);
  assert.equal(result.failed.length, 0);
  assert.equal((await run('shadow.inspect', { lightId: a })).freshness, 'current');
});

test('native skin and morph clips persist, clone and export intact', async t => {
  const { fixture } = await import('../benchmarks/model-fixture.js');
  const bridge = await bridgeFixture(t);
  let base = await bridge.startBridge(16384);
  async function run(operation, params = {}) {
    const result = await (await fetch(base + '/execute', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, params }),
    })).json();
    assert.equal(result.success, true, operation + ' ' + JSON.stringify(result.error));
    return result.result;
  }
  const path = join(bridge.checkout, 'model.glb');
  const bytes = Buffer.from(await fixture());
  await writeFile(path, bytes);
  const model = await run('model.import', { path });
  assert.equal(model.bones, 64);
  assert.equal(model.morphTargets, 1);
  assert.equal(model.clips.length, 2);
  assert.ok(model.jointNames.includes('Joint0'));
  assert.equal(model.morphMeshes[0].name, 'Body');
  const bad = Buffer.from(bytes);
  const header = JSON.parse(bad.toString('utf8', 20, 20 + bad.readUInt32LE(12)));
  const joints = header.accessors[header.meshes[0].primitives[0].attributes.JOINTS_0];
  const offset = 28 + bad.readUInt32LE(12) + (header.bufferViews[joints.bufferView].byteOffset ?? 0) + (joints.byteOffset ?? 0);
  bad[offset] = 255;
  await writeFile(path, bad);
  const rejected = await (await fetch(base + '/execute', {
    method: 'POST', headers: { 'Content-Type':'application/json' },
    body: JSON.stringify({ operation:'model.import', params:{ path } }),
  })).json();
  assert.equal(rejected.error.code, 'INVALID_GLB');
  assert.deepEqual(await run('model.list'), [model.id]);
  const operations = [
    { operation:'group.create', as:'actor', params:{ label:'Actor', modelId:model.id, castShadow:true } },
    { operation:'animation.create', as:'turn', params:{ targetId:{ $ref:'actor' }, property:'model',
      modelClip:'Turn1', weight:.5, startup:'paused' } },
  ];
  assert.equal((await run('scene.validateBatch', { operations })).valid, true);
  assert.deepEqual(await run('animation.list'), []);
  const { aliases } = await run('scene.applyBatch', { operations });
  const root = await run('scene.get', { id:aliases.actor });
  assert.ok((await run('scene.dependencies', { kind:'model', id:model.id })).inbound.length);
  const track = await run('animation.get', { id:aliases.turn });
  const invalidMask = await run('scene.validateBatch', { operations: [
    { operation:'animation.create', params:{ targetId: root.id, property:'model', modelClip:'Turn1', mask:['missing'] } },
  ] });
  assert.equal(invalidMask.valid, false);
  assert.equal((await run('animation.list')).length, 1);
  await run('animation.seek', { id: track.id, time: .7 });
  const ride = await run('animation.create', {
    times: [0,1], loop: 'once', startup: 'paused',
    route: { targetId: root.id, path: { interpolation: 'linear', closed: false, points: [[0,0,0],[0,0,-3]] },
      motion: { mode: 'distance-time', keyframes: [{time:0,distance:0},{time:3,distance:3},{time:4,distance:3}] } },
    channels: [{ targetId: root.id, property: 'model', modelClip: 'Turn-1', mask: ['Body'],
      phases: [{ mode:'distance', from:0, to:1, metersPerCycle:1, stop:{mode:'blend',distance:.5,pose:0} },
        { mode:'time', from:0, to:0 }] }],
  });
  const morph = model.morphMeshes[0].morphs[0];
  const expression = { type:'model.setMorphs', target:root.id, duration:0, morphs:[{mesh:'Body',morph,value:1}] };
  const trigger = await run('trigger.create', { source:{type:'manual'}, actions:[expression] });
  const invalidPose = await run('scene.validateBatch', {operations:[{operation:'trigger.create',params:{
    source:{type:'manual'}, actions:[{type:'model.setPose',target:root.id,joints:[{joint:'unknown',rotation:[0,0,0,1]}]}],
  }}]});
  assert.equal(invalidPose.valid, false);
  const template = await run('assembly.capture', { group: root.id, name: 'Actor template' });
  const exported = await run('scene.exportGlb', { ids: [root.id], filename: 'actor' });
  assert.deepEqual(await readFile(exported.path), bytes);
  await bridge.stopBridge();
  base = await bridge.startBridge(16384);
  assert.equal((await run('animation.get', { id: track.id })).playback.time, 0);
  assert.deepEqual(await run('model.get', { id: model.id }), model);
  assert.deepEqual((await run('trigger.get',{id:trigger.id})).definition.actions,[expression]);
  assert.deepEqual(Buffer.from(await (await fetch(base + '/models/' + model.id)).arrayBuffer()), bytes);
  const version = (await readFile(join(bridge.checkout, 'VERSION'), 'utf8')).trim();
  const { token } = await (await fetch(base + '/session', {
    headers: { 'X-VRBridge-Client': '1', 'X-VRBridge-Version': version },
  })).json();
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/live?version=' + version, token, { origin: base });
  const snapshot = JSON.parse((await once(socket, 'message'))[0]);
  socket.close();
  const world = new Scene();
  const renderer = createSceneRenderer(world);
  const registry = createRegistry();
  renderer.registerBehaviors(registry);
  const request = globalThis.fetch;
  const loads = t.mock.method(globalThis, 'fetch', (url, options) => request(new URL(url,base), options));
  await renderer(snapshot);
  await bridge.stopBridge();
  const act = async (...actions) => {
    const reply = await registry.dispatch({ requestId: 'offline', operation: 'action.execute', params: { actions } });
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    assert.ok(!reply.result.error, JSON.stringify(reply.result.error));
    return reply.result;
  };
  const { spawns } = await act({ type: 'assembly.spawn', target: template.id, position: [0,0,-2] },
    { type: 'animation.seek', target: track.id, time: .6 });
  renderer.tick(performance.now());
  const bodies = world.getObjectsByProperty('name','Body');
  assert.equal(bodies.length, 2);
  assert.ok(bodies.every(body => body.castShadow));
  assert.equal(bodies[0].geometry,bodies[1].geometry);
  assert.notEqual(bodies[0].skeleton,bodies[1].skeleton);
  await act({ type: 'spawn.despawn', target: { ref: 'spawn', id: spawns[0].id } });
  assert.equal(world.getObjectsByProperty('name','Body').length, 1);
  assert.equal(loads.mock.calls.filter(call => call.arguments[0].startsWith('/models/')).length, 1);
  await act(expression, {type:'model.setPose',target:root.id,duration:0,joints:[{joint:'Joint0',rotation:[0,0,0,1]}]},
    {type:'model.setGaze',target:root.id,lookAt:[1,1,1],joints:[{joint:'Joint0',forward:[0,0,1]}]});
  renderer.tick(performance.now()+100);
  const inspected = await registry.dispatch({requestId:'pose',operation:'model.inspectPose',params:{id:root.id}});
  assert.equal(inspected.success,true,JSON.stringify(inspected.error));
  assert.equal(inspected.result.gaze,'tracking');
  assert.equal(inspected.result.meshes[0].morphs[0].value,1);
  await act({type:'model.resetPose',target:root.id,duration:0});
  renderer.tick(performance.now()+200);
  const reset = await registry.dispatch({requestId:'pose',operation:'model.inspectPose',params:{id:root.id}});
  assert.deepEqual(reset.result.poseOverrides,[]);
  assert.deepEqual(reset.result.morphOverrides,[]);
  const { instantiateModel } = await import('../client/model.js');
  const source = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length), '');
  const parents = [new Object3D(), new Object3D()];
  const instances = parents.map(parent => instantiateModel(source, parent, { release() {} }));
  const pose = { ...track, playback: { phase: .7, status: 'paused', speed: 1, anchor: 0 } };
  instances[0].evaluate([pose], 0, row => row.weight);
  const body = parents[0].getObjectByName('Body');
  assert.ok(Math.abs(body.morphTargetInfluences[0] - .35) < 1e-6);
  assert.ok(body.skeleton.bones[0].quaternion.z > 0);
  assert.equal(parents[1].getObjectByName('Body').morphTargetInfluences[0], 0);
  const gait = ride.tracks.find(row => row.modelClip);
  const motion = [{ ...gait, playback: { phase: 2.75, status: 'paused', speed: 1, anchor: 0 } }];
  instances[0].evaluate(motion, 0, () => 1);
  assert.ok(Math.abs(body.morphTargetInfluences[0] - .375) < 1e-6);
  motion[0].playback.phase = 3.5;
  instances[0].evaluate(motion, 0, () => 1);
  assert.equal(body.morphTargetInfluences[0], 0);
  instances[0].evaluate([], 0, () => 1);
  assert.equal(body.morphTargetInfluences[0], 0);
  for (const instance of instances) instance.dispose();
});

test('navigation drives a model walk cycle and stops at distinct follow and arrival distances', async t => {
  const { fixture } = await import('../benchmarks/model-fixture.js');
  const bridge = await bridgeFixture(t);
  const base = await bridge.startBridge(32768);
  async function call(operation, params = {}) {
    return (await fetch(base + '/execute', {method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({operation, params})})).json();
  }
  async function run(operation, params = {}) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const path = join(bridge.checkout, 'gait.glb');
  await writeFile(path, Buffer.from(await fixture()));
  const asset = await run('model.import', {path});
  const {id:target} = await run('group.create', {label:'Walker',modelId:asset.id,position:[0,0,0]});
  const {id:marker} = await run('group.create', {label:'Goal',position:[0,0,4]});
  const {id:mapId} = await run('navigation.bake', {settings:{name:'Flat',bounds:{min:[-6,-1,-6],max:[6,3,6]},resolution:.2,
    profiles:[{id:'walker',radius:.3,height:1.7,step:.2,slope:35}]}});
  const definition = {target,mapId,profile:'walker',destination:{ref:'entity',id:marker},pursue:true,speed:1,
    arrival:.1,followDistance:1.2,forward:'positiveZ',locomotion:{idle:'Turn1',walk:'Turn-1',metersPerCycle:1,blendDuration:.2}};
  const invalid = await run('scene.validateBatch',{operations:[{operation:'navigation.create',params:{...definition,locomotion:{...definition.locomotion,walk:'missing'}}}]});
  assert.equal(invalid.valid,false);
  const {id} = await run('navigation.create',definition);
  assert.equal((await call('animation.create',{targetId:target,property:'model',modelClip:'Turn1'})).success,false);
  const version = (await readFile(join(bridge.checkout,'VERSION'),'utf8')).trim();
  const {token} = await (await fetch(base+'/session',{headers:{'X-VRBridge-Client':'1','X-VRBridge-Version':version}})).json();
  const socket = new WebSocket(base.replace('http:','ws:')+'/live?version='+version,token,{origin:base});
  const snapshot = JSON.parse((await once(socket,'message'))[0]); socket.close();
  const world = new Scene(), renderer = createSceneRenderer(world), registry = createRegistry();
  renderer.registerBehaviors(registry); renderer.registerDiagnostics(registry);
  const fetcher = globalThis.fetch;
  t.mock.method(globalThis,'fetch',(url,opts)=>fetcher(new URL(url,base),opts));
  await renderer(snapshot); await bridge.stopBridge();
  let now = performance.now();
  function tick(frames) { for (let i=0;i<frames;i++) renderer.tick(now+=1000/60); }
  async function viewer(operation,params) {
    const reply=await registry.dispatch({requestId:'gait',operation,params});
    assert.equal(reply.success,true,JSON.stringify(reply.error)); return reply.result;
  }
  async function action(type,fields={}) {
    const result=await viewer('action.execute',{actions:[{type,target:id,...fields}]});
    assert.equal(result.error,undefined,JSON.stringify(result.error));
  }
  const inspect=()=>viewer('navigation.inspect',{id});
  await action('navigation.start'); tick(90);
  const moving=await inspect();
  assert.equal(moving.status,'moving'); assert.ok(moving.locomotion.walkWeight>.9);
  assert.ok(Math.abs(moving.locomotion.phase - moving.foot[2]%1)<.05);
  const pose=await viewer('scene.inspectTransform',{id:target});
  assert.ok(pose.world.matrix[10]>.95,'positive-Z model faces positive-Z destination');
  tick(300);
  const holding=await inspect();
  assert.equal(holding.status,'holding'); assert.ok(holding.foot[2]>2.7 && holding.foot[2]<3.0);
  assert.equal(holding.locomotion.walkWeight,0);
  await action('navigation.goTo',{position:[0,0,4]}); tick(180);
  const arrived=await inspect(); assert.equal(arrived.status,'arrived'); assert.ok(arrived.foot[2]>3.85);
  assert.equal(arrived.locomotion.walkWeight,0);
  const result=await viewer('action.execute',{actions:[{type:'model.setPose',target,joints:[{joint:'Joint0',rotation:[0,0,0,1]}],duration:0}]});
  assert.equal(result.error,undefined);
});
