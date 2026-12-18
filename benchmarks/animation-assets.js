// node --expose-gc benchmarks/animation-assets.js
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSceneStorage } from '../server/scene-storage.js';
import { packAnimations } from '../server/animation-assets.js';
import { animationDecoder } from '../client/animation-assets.js';

async function median(run) {
  const times = [];
  for (let i = 0; i < 11; i++) {
    global.gc();
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[5];
}

async function measureViewer(message, packed) {
  const json = JSON.stringify(message);
  function load() {
    const { decode, signature } = animationDecoder();
    const scene = packed ? decode(JSON.parse(json)) : JSON.parse(json);
    return { scene, signatures: scene.animations.map(track => packed ? signature(track) : JSON.stringify(track)) };
  }
  const ms = await median(load);
  await new Promise(resolve => setImmediate(resolve));
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const viewer = load();
  global.gc();
  const retained = process.memoryUsage().heapUsed - before;
  console.log({ packed, bytes: Buffer.byteLength(json), ms, retained,
    sequences: new Set(viewer.scene.animations.map(row => row.keyframes).filter(Boolean)).size });
}

const dir = await mkdtemp(join(tmpdir(), 'animation-bench-'));
try {
  for (const name of ['scene.json', 'navigation', 'instances', 'clips']) {
    try { await cp(join('scene-data', name), join(dir, name), { recursive: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const load = () => openSceneStorage(dir);
  const storage = await load();
  const { animations, assemblies, clipAssets } = storage.initial;
  const manifest = () => stat(join(dir, 'scene.json')).then(row => row.size);
  const before = await manifest();
  await storage.save(storage.initial);
  const files = await readdir(join(dir, 'clips'));
  let payload = 0;
  for (const file of files) payload += (await stat(join(dir, 'clips', file))).size;
  console.log({ before, after: await manifest(), files: files.length, payload, ms: await median(load) });
  const { initial } = await load();
  assert.deepEqual(initial.animations, animations);
  assert.deepEqual(initial.assemblies, assemblies);
  assert.deepEqual(initial.clipAssets, clipAssets);
  const message = { type: 'scene.snapshot', animations, assemblies };
  await measureViewer(message, false);
  await measureViewer(packAnimations(message), true);
} finally {
  await rm(dir, { recursive: true, force: true });
}
