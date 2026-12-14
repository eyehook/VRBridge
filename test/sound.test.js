import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, Scene } from 'three';
import { createRegistry, invalid } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

function audio() {
  const xyz = () => ({ positionX: {}, positionY: {}, positionZ: {} });
  const node = () => ({ connect() {}, disconnect() {} });
  const sources = [], panners = [];
  return {
    state: 'suspended', sources, panners, destination: {},
    listener: { ...xyz(), forwardX: {}, forwardY: {}, forwardZ: {}, upX: {}, upY: {}, upZ: {} },
    async resume() { this.state = 'running'; },
    async decodeAudioData() { return {}; },
    createGain: () => ({ ...node(), gain: {} }),
    createPanner() {
      const panner = { ...node(), ...xyz() };
      panners.push(panner);
      return panner;
    },
    createBufferSource() {
      const source = { ...node(), start() { this.started = true; }, stop() { this.stopped = true; } };
      sources.push(source);
      return source;
    },
  };
}

const soundId = 'sound-00000000-0000-0000-0000-000000000000';
const play = { type: 'sound.play', soundId };
const loop = { ...play, channel: 'motor', loop: true, volume: 0.4 };
const stop = { type: 'sound.stop', channel: 'motor' };

async function fixture(t, initial = { objects: [], nextId: 0 }, ok = true) {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('clip', { status: ok ? 200 : 404 }));
  const context = audio();
  const registry = createRegistry();
  const head = { matrix: new Matrix4(), status: 'current' };
  const hand = { matrix: new Matrix4(), status: 'current' };
  const frames = new Map([['headset', head], ['leftController', hand]]);
  const render = createSceneRenderer(new Scene(), frames, { createAudioContext: () => context });
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  let pending, saved;
  const state = createSceneState({ maxObjects: 32, maxDimension: 1000, maxScale: 1000 }, {
    initial, sounds: new Map([[soundId, { soundId }]]),
    save: async value => { saved = structuredClone(value); },
    publish: change => { pending = render(change); },
    queryViewer: (operation, params) => registry.dispatch({ operation, params }),
  });
  async function restore() {
    for (const message of state.snapshot()) await render(...message);
  }
  await restore();
  const call = async (op, params = {}) => {
    const reply = await state.execute(op, params);
    await pending;
    return reply;
  };
  const run = async (op, params) => {
    const reply = await call(op, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    assert.equal(invalid(reply.result, state.operations.find(d => d.name === op).response), null);
    return reply.result;
  };
  return { context, render, head, hand, fetch, restore, run, call, registry, saved: () => saved };
}

test('audio activation, overlapping effects, replacement, limits and reset', async t => {
  const { context, render, run, call, restore, fetch } = await fixture(t);
  const inspect = () => run('sound.inspect');
  assert.equal((await call('action.execute', play)).error.code, 'AUDIO_BLOCKED');
  assert.equal((await inspect()).lastError.code, 'AUDIO_BLOCKED');
  render.activateAudio();
  assert.equal((await inspect()).ready, true);
  for (const bad of [{ ...play, loop: true }, { ...play, volume: 2 }, { ...stop, channel: '' }]) {
    assert.equal((await call('action.execute', bad)).error.code, 'INVALID_PARAMETERS');
  }
  const batch = await run('action.executeBatch', { actions: [play, play, loop, loop, { ...play, soundId: 'missing' }, stop] });
  assert.equal(batch.completed, 4);
  assert.equal(batch.error.code, 'SOUND_NOT_FOUND');
  assert.equal(batch.remaining, 1);
  assert.equal(context.sources[2].stopped, true);
  assert.equal(context.sources[0].buffer, context.sources[3].buffer);
  context.sources[0].onended();
  await restore();
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal((await inspect()).activeCount, 2);
  await run('action.execute', stop);
  await run('action.execute', stop);
  assert.equal((await inspect()).activeCount, 1);
  for (let i = 1; i < 16; i++) await run('action.execute', play);
  assert.equal((await call('action.execute', play)).error.code, 'VOICE_LIMIT');
  await render({ type: 'scene.clear' });
  assert.equal((await inspect()).activeCount, 0);
  await run('action.execute', loop);
  await render({ type: 'scene.sounds', sounds: [] });
  assert.equal((await inspect()).activeCount, 0);
});

test('saved controller and pressable sounds restore offline, track anchors and protect assets', async t => {
  const { run, call, saved } = await fixture(t);
  const { id } = await run('scene.create', { type: 'box', position: [0, 0, 0] });
  const { id: pressable } = await run('pressable.create', {
    target: id, axis: [0, 0, 1], shape: { type: 'box', dimensions: [0.2, 0.2, 0.1] },
    travel: 0.02, threshold: 0.015, returnSpeed: 0.1,
  });
  const anchor = { kind: 'entity', id };
  const source = { type: 'controller', hand: 'right', button: 'primary', event: 'press' };
  const trigger = { source, actions: [{ ...loop, anchor }] };
  const params = { operations: [{ operation: 'trigger.create', params: trigger }] };
  await run('scene.validateBatch', params);
  await run('scene.applyBatch', params);
  await run('trigger.create', { source: { type: 'pressable', pressable, event: 'press' }, actions: [play] });
  assert.equal((await call('trigger.create', { source, actions: [{ ...play, soundId: 'bad' }] })).error.code, 'SOUND_NOT_FOUND');
  assert.equal((await call('sound.delete', { soundId })).error.code, 'SOUND_IN_USE');
  assert.equal((await run('scene.dependencies', { kind: 'sound', id: soundId })).inbound.length, 2);
  assert.deepEqual((await run('scene.summary')).triggers[0].actions[0], { type: play.type, anchor, soundId, channel: loop.channel });
  const restored = await fixture(t, saved());
  const { render, context, head, hand } = restored;
  render.activateAudio();
  render.tick(100, [{ hand: 'right', button: 4, event: 'press' }]);
  assert.equal(context.sources[0].loop, true);
  for (const z of [-0.13, -0.11, -0.09]) {
    hand.matrix.setPosition(0, 0, z);
    render.tick(200 + z * 500);
  }
  assert.equal(context.sources.length, 2);
  assert.ok(context.panners[0].positionZ.value > 0.014);
  head.status = 'lastKnown';
  render.tick(210);
  assert.equal((await restored.run('sound.inspect')).active[0].muted, true);
  head.status = 'current';
  head.matrix.setPosition(2, 3, 4);
  render.tick(230);
  assert.equal(context.listener.positionX.value, 2);
  assert.equal((await restored.run('sound.inspect')).active[0].muted, false);
  assert.equal(restored.fetch.mock.callCount(), 1);
  assert.equal(restored.saved(), undefined);
  await restored.run('scene.delete', { id });
  assert.equal(context.sources[0].stopped, true);
  assert.deepEqual(await restored.run('trigger.list'), []);
});

test('missing assets are visible in scene load, sound inspection and execution errors', async t => {
  const { registry, run, call } = await fixture(t, undefined, false);
  const report = await registry.dispatch({ operation: 'diagnostics.sceneLoad', params: {} });
  assert.equal(report.result.sounds[0].status, 'unavailable');
  assert.equal((await run('sound.inspect')).assets[0].status, 'unavailable');
  assert.equal((await call('action.execute', play)).error.code, 'SOUND_UNAVAILABLE');
});

test('spatial playback follows animated parents and cloned anchors share the asset', async t => {
  const { run, render, context } = await fixture(t);
  render.activateAudio();
  const child = await run('scene.create', { type: 'box', position: [0, 0, 0] });
  const group = await run('group.create', { label: 'Moving panel', children: [child.id] });
  const track = await run('animation.create', {
    targetId: group.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [3, 0, 0] }],
  });
  const trigger = await run('trigger.create', { source: { type: 'manual' },
    actions: [{ ...loop, anchor: { kind: 'entity', id: child.id } }] });
  await run('trigger.invoke', { id: trigger.id });
  await run('animation.seek', { id: track.id, time: 1 });
  render.tick();
  assert.equal(context.panners[0].positionX.value, 3);
  const clone = await run('scene.clone', { id: group.id, label: 'Second panel', behaviors: 'internal', externalReferences: 'reject' });
  const copy = await run('trigger.get', { id: clone.ids[trigger.id] });
  assert.deepEqual(copy.definition.actions[0], { ...loop, anchor: { kind: 'entity', id: clone.ids[child.id] } });
});
