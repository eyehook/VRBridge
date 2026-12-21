import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openSceneStorage } from '../server/scene-storage.js';
import { packAnimations } from '../server/animation-assets.js';
import { animationDecoder } from '../client/animation-assets.js';

const keyframes = [{ time: 0, value: 1 }, { time: Math.PI, value: 2, easing: 'linear' }];
const animations = ['a','b'].map(id => ({ id, startup: 'paused', easing: 'linear', loop: 'once', speed: 1, duration: Math.PI, keyframes: structuredClone(keyframes) }));
const assemblies = [{ animations: [structuredClone(animations[0])] }];
const clipAssets = [{ id: 'c', clip: { times: [0, Math.PI], channels: [{ values: [1, 2] }] } }];

test('format 11 shares samples, rolls back and retires unreferenced files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'clip-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'scene.json');
  const files = () => readdir(join(dir, 'clips'));
  const templates = [...assemblies, { clips: [{ key: 'walk', clip: clipAssets[0].clip }] }];
  const legacy = JSON.stringify({ format: 10, objects: [], nextId: 0, animations, assemblies: templates, clipAssets });
  await writeFile(file, legacy);
  await assert.rejects(openSceneStorage(dir), error => error.cause.message.includes('Expected format 11'));
  assert.equal(await readFile(file, 'utf8'), legacy);
  await rm(file);
  const original = await openSceneStorage(dir);
  await original.save({ ...original.initial, animations, assemblies: templates, clipAssets, paths: [] });
  const manifest = JSON.parse(await readFile(file));
  assert.equal(manifest.format, 11);
  assert.equal((await files()).length, 2);
  assert.equal(manifest.animations[0].channels[0].keyframes, manifest.assemblies[0].animations[0].channels[0].keyframes);
  const storage = await openSceneStorage(dir);
  const { initial } = storage;
  assert.deepEqual(initial.animations, animations);
  assert.deepEqual(initial.clipAssets, clipAssets);
  assert.equal(initial.clipAssets[0].clip, initial.assemblies[1].clips[0].clip);
  assert.equal(initial.animations[1].keyframes, initial.assemblies[0].animations[0].keyframes);
  const broken = await openSceneStorage(dir, async () => { throw new Error('disk full'); });
  await assert.rejects(broken.save({ ...initial, animations: [{ keyframes: keyframes.slice(0, 1) }] }), /disk full/);
  assert.equal((await files()).length, 2);
  assert.deepEqual((await openSceneStorage(dir)).initial.animations, animations);
  await storage.save({ ...initial, animations: [], assemblies, clipAssets: [] });
  assert.equal((await files()).length, 1);
  const path = join(dir, 'clips', (await files())[0]);
  await writeFile(path, gzipSync('[]'));
  await assert.rejects(openSceneStorage(dir), error => error.cause.message.includes('checksum'));
  await rm(path);
  await assert.rejects(openSceneStorage(dir), error => error.cause.code === 'ENOENT');
  await storage.save({ ...initial, animations: [], assemblies: [], clipAssets: [] });
  assert.deepEqual(await files(), []);
});

test('snapshot, incremental edits and templates share samples with independent clocks', () => {
  const { decode, signature } = animationDecoder();
  const send = message => decode(JSON.parse(JSON.stringify(packAnimations(message))));
  assert.throws(() => decode({ type: 'scene.snapshot', animations: [{id:'a', channels:animations.map(({id,keyframes}) => ({id:'c'+id,keyframes}))}] }), /Missing animation samples/);
  const snapshot = send({ type: 'scene.snapshot', animations, assemblies });
  const [a, b] = snapshot.animations;
  assert.equal(a.keyframes, b.keyframes);
  assert.equal(a.keyframes, snapshot.assemblies[0].animations[0].keyframes);
  const change = upsert => send({ type: 'scene.transaction', changes: [
    { type: 'scene.animations', upsert, deleted: [] },
  ] }).changes[0].upsert[0];
  const next = change([{ ...a, playback: { speed: 2 } }]);
  assert.equal(next.keyframes, a.keyframes);
  assert.equal(b.playback, undefined);
  assert.notEqual(signature(next), signature(a));
  assert.equal(signature(change([a])), signature(a));
  const edited = change([{ ...a, keyframes: [keyframes[0], { time: Math.PI, value: 3 }] }]);
  assert.notEqual(signature(edited), signature(a));
  assert.deepEqual(b.keyframes, keyframes);
});
