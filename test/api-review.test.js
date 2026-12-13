import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { invalid } from '../client/operations.js';
import { sceneOperations } from '../client/api-schema.js';
import { errorStatuses, statusFor } from '../server/transport.js';
import { createApi } from '../server/api.js';
import { createSceneState } from '../server/scene.js';

test('creation errors preserve branch field paths and distinguish ambiguous schemas', () => {
  const schema = sceneOperations({ maxDimension: 10, maxScale: 20 }).create.parameters;
  assert.match(invalid({ type: 'box', geometry: { width: 17 } }, schema), /params.geometry.width.*10.*17/);
  assert.match(invalid({ type: 'box', walkable: 1 }, schema), /params.walkable.*boolean/);
  assert.match(invalid({ type: 'bogus' }, schema), /params.type/);
  assert.match(invalid(1, { oneOf: [{ type: 'integer' }, { type: 'number' }] }), /multiple/);
});

test('operation errors have deliberate HTTP statuses', async () => {
  for (const dir of ['client', 'server']) {
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.js')) continue;
      const source = await readFile(dir + '/' + file, 'utf8');
      for (const [, code] of source.matchAll(/new OperationError\('([A-Z_]+)'/g)) {
        assert.ok(errorStatuses.has(code), code);
      }
    }
  }
  assert.equal(statusFor({ error: { code: 'UNEXPECTED' } }), 500);
});

test('startup handler reports a missing module before application initialization', async () => {
  const html = await readFile('client/index.html', 'utf8');
  const script = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const status = {};
  const run = new (async function() {}).constructor('document', 'console', script);
  await run({ querySelector: () => status }, { error() {} });
  assert.match(status.textContent, /startup failed.*reload.*client.js/i);
});

test('capacity uses configured limits and readiness tolerates missing viewer data', async () => {
  const scene = createSceneState({ maxObjects: 103, maxDimension: 42, maxScale: 30, maxInstances: 50 },
    { initial: { objects: [], nextId: 0 }, async save() {}, publish() {} });
  let result = { viewerVersion: '1', immersive: true, trackingAvailable: false, sceneLoaded: true, lastError: null };
  const api = createApi(scene, null, async () => ({ success: true, result }),
    { version: '1', connected: () => true, maxRequestBytes: 500 });
  await api('scene.create', { type: 'box' });
  const capacity = (await api('api.capacity', {})).result;
  assert.equal(capacity.objects.remaining, 102);
  assert.equal(capacity.maxDimension, 42);
  assert.equal(capacity.instances.limit, 50);
  assert.equal((await api('diagnostics.status', {})).result.trackingAvailable, false);
  result = {};
  assert.equal((await api('diagnostics.status', {})).result.lastError, 'INVALID_RESPONSE');
});
