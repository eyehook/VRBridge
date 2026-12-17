import test from 'node:test';
import assert from 'node:assert/strict';
import { createNavigationMotion } from '../client/navigation-motion.js';
import { Matrix4, Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry, invalid } from '../client/operations.js';
import { createSceneState } from '../server/scene.js';

const settings = { name: 'Court', bounds: { min: [-10,-1,-10], max: [10,7,10] }, resolution: 0.25,
  profile: { radius: 0.3, height: 1.2, maxSlopeDegrees: 30, maxStep: 0.2, maxDrop: 0.3 } };
const limits = { maxObjects: 64, maxScale: 20, maxDimension: 20 };
const near = (p, q) => assert.ok(Math.hypot(...p.map((v,i) => v-q[i])) < 0.001, p + ' vs ' + q);
const go = (target, destination) => ({ type: 'navigation.goTo', target, destination });
const stop = target => ({ type: 'navigation.stop', target });
const binding = (groupId, mapId) => ({ groupId, mapId, destination: [4,0,0], speed: 1, arrivalRadius: 0 });

async function fixture(t, options = {}) {
  const frames = new Map();
  let saved, viewer, render, pending = Promise.resolve(), requests = 0;
  const publish = change => {
    if (render) pending = pending.then(() => render(change));
  };
  const bridge = createSceneState(limits, {
    initial: { objects: [], nextId: 0 }, save: async data => { saved = structuredClone(data); }, publish,
    queryViewer: (operation, params) => viewer ? viewer.dispatch({ requestId: 'test', operation, params })
      : { success: false, error: { code: 'DISCONNECTED', message: 'No viewer.' } },
  });
  t.mock.method(globalThis, 'fetch', async url => {
    requests++;
    return new Response(await bridge.navigationAsset(url.split('/').pop()));
  });
  const call = (op, params = {}) => bridge.execute(op, params);
  async function run(op, params) {
    const reply = await call(op, params);
    assert.ok(reply.success, op + ' ' + JSON.stringify(reply.error));
    await pending;
    assert.equal(invalid(reply.result, bridge.operations.find(d => d.name === op).response), null);
    return reply.result;
  }
  async function connect(fresh = true) {
    if (fresh) {
      viewer = createRegistry();
      render = createSceneRenderer(new Scene(), frames);
      render.registerBehaviors(viewer);
      render.registerDiagnostics(viewer);
    }
    await render(bridge.snapshot().next().value[0]);
  }
  const { mapId } = await run('navigation.bake', { ...settings, ...options });
  const { id: groupId } = await run('group.create', { label: 'Rover' });
  return { run, call, connect, mapId, groupId, frames, tick: (time, events) => render.tick(time, events), requests: () => requests,
    saved: () => saved, inspect: (id, includeWaypoints = false) => run('navigation.inspect', { id, includeWaypoints }) };
}

test('offline courtyard at 60, 72 and 90 Hz, yaw-local offset, held pose and child transform', async t => {
  const { run, call, connect, mapId, groupId, tick, requests, saved, inspect } = await fixture(t);
  const pivot = [0,0.4,-0.5];
  await run('scene.update', { id: groupId, position: pivot, scale: 2 });
  const child = await run('scene.create', { type: 'box', position: [0,0.4,-1.5] });
  await run('parent.set', { children: [child.id], parent: { kind: 'group', id: groupId } });
  await run('animation.create', { targetId: child.id, property: 'position',
    keyframes: [{ time: 0, value: [0,0.2,0] }, { time: 1, value: [0,0.5,0] }] });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), autoStart: true, faceRoute: true,
    pivotOffset: pivot, arrivalRadius: 0.125 });
  assert.equal((await call('navigation.inspect', { id })).error.code, 'DISCONNECTED');
  for (const hz of [60,72,90]) {
    await connect();
    const before = requests();
    for (let i = 0; i <= hz * 5; i++) {
      tick(i * 1000 / hz);
      if (i === hz * 2) {
        const status = await inspect(id);
        assert.equal(status.status, 'moving');
        assert.equal(status.waypoints, undefined);
        near(status.foot, [2,0,0]);
        near(status.pivot, [2.5,0.4,0]);
        near((await run('scene.inspectTransform', { id: groupId })).world.position, status.pivot);
        const world = (await run('scene.inspectTransform', { id: child.id })).world.position;
        near([world[0], world[2]], [3.5,0]);
        assert.ok(world[1] > 0.5);
      }
    }
    const result = await inspect(id, true);
    assert.equal(result.status, 'arrived');
    near(result.foot, [3.875,0,0]);
    assert.equal(result.lastTerminal.event, 'arrived');
    assert.equal(result.waypoints.length, 17);
    assert.equal(requests(), before);
  }
  assert.deepEqual(saved().objects.find(o => o.id === groupId).position, pivot);
  assert.deepEqual((await run('scene.get', { id: groupId })).position, pivot);
});

test('sliced planning, cancellation, retarget, frame cap, reconnect, replacement and stale maps', async t => {
  const { run, call, connect, mapId, groupId, tick, requests, inspect } = await fixture(t, { resolution: 0.1 });
  const definition = { ...binding(groupId, mapId), speed: 10 };
  const { id } = await run('navigation.create', definition);
  await connect();
  const action = a => run('action.execute', { actions: [a] });
  tick(0);
  await action(go(id, [10,0,0]));
  tick(100);
  assert.equal((await inspect(id)).status, 'planning');
  await action(stop(id));
  tick(200);
  assert.equal((await inspect(id)).lastTerminal, undefined);
  near((await inspect(id)).foot, [0,0,0]);
  await action(go(id, [4,0,0]));
  tick(1200);
  near((await inspect(id)).foot, [1,0,0]);
  await action(go(id, [1,0,-4]));
  tick(1300);
  near((await inspect(id)).foot, [1,0,-1]);
  await run('state.create', { key: 'test', initial: 1 });
  await connect(false);
  assert.equal(requests(), 1);
  tick(1400);
  near((await inspect(id)).foot, [1,0,-2]);
  await action(stop(id));
  tick(1500);
  assert.equal((await inspect(id)).status, 'idle');
  near((await inspect(id)).foot, [1,0,-2]);
  await run('navigation.replace', { id, definition });
  assert.equal((await inspect(id)).resetReason, 'bindingReplaced');
  near((await inspect(id)).foot, [0,0,0]);
  await action(go(id, [10,0,0]));
  tick(1600);
  await run('navigation.bake', { ...settings, mapId });
  assert.equal((await inspect(id)).reason, 'mapReplaced');
  tick(1700);
  near((await inspect(id)).foot, [0,0,0]);
  await action(go(id, [4,0,0]));
  tick(1800);
  await run('scene.create', { type: 'box', collidable: true, position: [2,0,0] });
  tick(1900);
  const blocked = await inspect(id);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'mapStale');
  near(blocked.foot, [1,0,0]);
  assert.equal((await call('action.execute', { actions: [go(id, [4,0,0])] })).error.code, 'NAVIGATION_STALE');
  await run('navigation.bake', { ...settings, mapId });
  tick(2000);
  assert.equal((await inspect(id)).status, 'blocked');
  assert.equal((await inspect(id)).requestId, blocked.requestId);
});

test('first-frame arrival, offline trigger actions, evaluated target sampling and fresh restart', async t => {
  const { run, connect, tick, mapId, groupId, inspect } = await fixture(t);
  const marker = await run('group.create', { label: 'Station', position: [3,0,0] });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), destination: [0,0,0], autoStart: true });
  const trigger = await run('trigger.create', { source: { type: 'manual' },
    actions: [go(id, { ref: 'entity', id: marker.id })] });
  await connect();
  tick(0);
  assert.equal((await inspect(id)).status, 'arrived');
  await run('trigger.invoke', { id: trigger.id });
  await run('scene.update', { id: marker.id, position: [5,0,0] });
  tick(100);
  near((await inspect(id)).sampledDestination, [3,0,0]);
  await run('action.execute', { actions: [go(id, [11,0,0])] });
  tick(200);
  assert.equal((await inspect(id)).reason, 'outsideBounds');
  await connect();
  tick(300);
  assert.equal((await inspect(id)).status, 'arrived');
  near((await inspect(id)).foot, [0,0,0]);
});

test('exclusive root ownership in both edit orders and protected deletion previews', async t => {
  const { call, run, mapId, groupId } = await fixture(t);
  const station = await run('group.create', { label: 'Station' });
  const press = { target: groupId, axis: [0,0,1], shape: { type: 'box', dimensions: [1,1,1] },
    travel: 0.02, threshold: 0.015, returnSpeed: 0.1 };
  const drivers = [
    ['motion', { target: groupId, radius: 0.2 }],
    ['pressable', press],
    ['animation', { targetId: groupId, property: 'position',
      keyframes: [{ time: 0, value: [0,0,0] }, { time: 1, value: [0,1,0] }] }],
  ];
  const conflict = async (op, params) => assert.equal((await call(op, params)).error?.code, 'NAVIGATION_CONFLICT', op);
  const def = { ...binding(groupId, mapId), destination: { ref: 'entity', id: station.id } };
  for (const [kind, data] of drivers) {
    const { id } = await run(kind + '.create', data);
    await conflict('navigation.create', def);
    await run(kind + '.delete', { id });
  }
  const parent = { parent: { kind: 'group', id: station.id }, children: [groupId] };
  await run('parent.set', parent);
  await conflict('navigation.create', def);
  await run('parent.set', { ...parent, parent: null });
  await run('scene.update', { id: groupId, rotation: [1,0,0,0] });
  await conflict('navigation.create', def);
  await run('scene.update', { id: groupId, rotation: [0,0,0,1] });
  const { id } = await run('navigation.create', def);
  await conflict('navigation.create', def);
  for (const [kind, data] of drivers) await conflict(kind + '.create', data);
  await conflict('parent.set', parent);
  await conflict('scene.update', { id: groupId, position: [1,0,0] });
  await conflict('navigation.deleteMap', { mapId });
  await conflict('group.ungroup', { id: groupId });
  await conflict('scene.delete', { cascade: true, id: station.id });
  const preview = await run('scene.delete', { id: station.id, preview: true });
  assert.equal(preview.report.blockedBy[0].id, id);
  const links = await run('scene.dependencies', { kind: 'navigation', id });
  assert.deepEqual(links.outbound.map(link => link.to.id), [groupId, mapId, station.id]);
  assert.equal((await run('scene.summary')).navigation[0].groupId, groupId);
  assert.equal((await run('navigation.list')).length, 1);
  assert.equal((await run('navigation.get', { id })).definition.autoStart, false);
  await run('navigation.delete', { id });
  await run('scene.delete', { cascade: true, id: groupId });
});

test('batch aliases, cloning, nested action dependencies and clear', async t => {
  const { run, call, mapId, saved, connect, tick, inspect } = await fixture(t);
  const operations = [
    { operation: 'group.create', as: 'root', params: { label: 'Clone source' } },
    { operation: 'group.create', as: 'station', params: { label: 'Child',
      parent: { kind: 'group', id: { $ref: 'root' } } } },
    { operation: 'navigation.create', as: 'trip', params: { ...binding({ $ref: 'root' }, mapId),
      destination: { ref: 'entity', id: { $ref: 'station' } } } },
  ];
  assert.equal((await run('scene.validateBatch', { operations })).valid, true);
  assert.deepEqual(await run('navigation.list'), []);
  const { aliases } = await run('scene.applyBatch', { operations });
  const clone = await run('scene.clone', { id: aliases.root, behaviors: 'internal', offset: [1,0,0] });
  const copy = await run('navigation.get', { id: clone.ids[aliases.trip] });
  assert.equal(copy.definition.groupId, clone.id);
  assert.equal(copy.definition.destination.id, clone.ids[aliases.station]);
  assert.equal(copy.definition.mapId, mapId);
  const target = await run('group.create', { label: 'Alternate' });
  await run('state.create', { key: 'ready', initial: false });
  const { id } = await run('trigger.create', { source: { type: 'manual' }, actions: [{ type: 'flow.if',
    condition: { op: 'eq', left: { state: 'ready' }, right: { literal: true } },
    then: [go(aliases.trip, { ref: 'entity', id: target.id })], else: [stop(copy.id)] }] });
  for (const bindingId of [aliases.trip, copy.id]) {
    assert.equal((await call('navigation.delete', { id: bindingId })).error.code, 'NAVIGATION_CONFLICT');
  }
  assert.equal((await call('scene.delete', { cascade: true, id: target.id })).error.code, 'NAVIGATION_CONFLICT');
  assert.equal((await run('scene.dependencies', { id: target.id })).inbound[0].from.id, id);
  const restored = createSceneState(limits, { initial: saved() });
  assert.equal((await restored.execute('navigation.list', {})).result.length, 2);
  await connect();
  tick(0);
  assert.equal((await inspect(copy.id)).status, 'idle');
  await run('scene.clear');
  assert.deepEqual(await run('navigation.list'), []);
  assert.deepEqual(await run('navigation.listMaps'), []);
});

test('one verified load per generation, stale startup and map download failure', async t => {
  const { run, call, connect, tick, mapId, groupId, inspect, requests } = await fixture(t);
  const second = await run('group.create', { label: 'Second' });
  const a = await run('navigation.create', { ...binding(groupId, mapId), autoStart: true });
  const b = await run('navigation.create', { ...binding(second.id, mapId), autoStart: true });
  await connect();
  tick(0);
  assert.equal(requests(), 1);
  await run('navigation.debug', { enabled: true, mapId, bounds: { min: [0,-1,0], max: [1,1,1] } });
  await run('navigation.debug', { enabled: false });
  assert.equal(requests(), 1);
  await run('navigation.bake', { ...settings, mapId });
  assert.equal(requests(), 2);
  for (const { id } of [a,b]) assert.equal((await inspect(id)).reason, 'mapReplaced');
  globalThis.fetch.mock.mockImplementation(async () => new Response('invalid'));
  await connect();
  tick(0);
  assert.equal((await inspect(a.id)).reason, 'mapUnavailable');
  assert.equal((await inspect(a.id)).status, 'idle');
  assert.equal((await call('action.execute', { actions: [go(a.id, [2,0,0])] })).result.error.code, 'NAVIGATION_UNAVAILABLE');
  await run('scene.create', { type: 'box', collidable: true, position: [3,1,1] });
  await connect();
  tick(0);
  assert.equal((await inspect(a.id)).reason, 'mapStale');
  assert.equal((await inspect(a.id)).status, 'idle');
});

test('a spatial trigger sees the new pose on the same frame and can stop the next step', async t => {
  const { run, connect, tick, mapId, groupId, inspect } = await fixture(t);
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), speed: 10, autoStart: true });
  const gate = await run('group.create', { label: 'Gate', position: [1,0,0] });
  const volume = await run('volume.create', { anchor: { ref: 'entity', id: gate.id }, shape: { type: 'sphere', radius: 0.1 } });
  await run('trigger.create', { source: { type: 'spatial', event: 'enter', volume: volume.id,
    targets: [{ anchor: { ref: 'entity', id: groupId } }] }, actions: [stop(id)] });
  await connect();
  tick(0);
  tick(100);
  assert.equal((await inspect(id)).status, 'idle');
  tick(200);
  near((await inspect(id)).foot, [1,0,0]);
});

const sourceFor = (navigation, event) => ({ type: 'navigation', navigation, event });
const increment = key => ({ type: 'state.add', key, operand: { literal: 1 } });

test('a closing door clips a fast sweep, then a blocked handler reopens and retries once offline', async t => {
  const { run, connect, mapId, groupId, tick, inspect, requests } = await fixture(t);
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), speed: 30, autoStart: true });
  await run('scene.create', { type: 'box', collidable: true, parent: { kind: 'group', id: groupId } });
  const door = await run('scene.create', { type: 'box', collidable: true, position: [2,3,0],
    geometry: { width: 0.02, height: 2, depth: 2 } });
  const track = await run('animation.create', { targetId: door.id, property: 'position',
    keyframes: [{ time: 0, value: [0,0,0] }, { time: 1, value: [0,-2,0] }] });
  const seek = time => ({ type: 'animation.seek', target: track.id, time });
  await run('navigation.bake', { ...settings, mapId });
  for (const key of ['blocks','arrivals']) await run('state.create', { key, initial: 0 });
  const blocked = await run('trigger.create', { source: sourceFor(id, 'blocked'),
    actions: [increment('blocks'), seek(0), go(id, [4,0,0])] });
  const arrived = await run('trigger.create', { source: sourceFor(id, 'arrived'), actions: [increment('arrivals')] });
  await connect();
  const before = requests();
  await run('action.execute', { actions: [{ type: 'animation.pause', target: track.id }] });
  await run('action.execute', { actions: [seek(0)] });
  tick(0);
  tick(30);
  near((await inspect(id)).foot, [0.9,0,0]);
  await run('action.execute', { actions: [seek(1)] });
  tick(130);
  const retry = await inspect(id);
  assert.equal(retry.status, 'planning');
  assert.equal(retry.requestId, 2);
  near(retry.foot, [1.69,0,0]);
  assert.deepEqual(retry.lastTerminal, { event: 'blocked', requestId: 1, position: retry.foot,
    reason: 'obstruction', blockerId: door.id });
  assert.deepEqual((await run('trigger.inspect', { id: blocked.id })).last.match, retry.lastTerminal);
  tick(230);
  const result = await inspect(id);
  assert.equal(result.status, 'arrived');
  assert.deepEqual((await run('trigger.inspect', { id: arrived.id })).last.match,
    { event: 'arrived', requestId: 2, position: result.foot });
  await connect(false);
  tick(330);
  assert.equal(requests(), before);
  for (const key of ['blocks','arrivals']) assert.equal((await run('state.inspect', { key })).value, 1);
});

test('navigation sources protect bindings, clone with their owner and dispatch by binding then trigger', async t => {
  const { run, call, connect, mapId, groupId, tick } = await fixture(t);
  const create = async group => (await run('navigation.create', { ...binding(group, mapId),
    autoStart: true, destination: [0,0,0] })).id;
  const first = await create(groupId);
  const second = await create((await run('group.create', { label: 'Second' })).id);
  await run('state.create', { key: 'order', initial: 0 });
  const handler = (id, value) => run('trigger.create', { source: sourceFor(id, 'arrived'),
    actions: [{ type: 'state.set', key: 'order', operand: { literal: value } }] });
  await handler(second, 2);
  await handler(second, 3);
  const trigger = await handler(first, 1);
  assert.equal((await call('navigation.delete', { id: first })).error.code, 'NAVIGATION_CONFLICT');
  await connect();
  tick(0);
  assert.equal((await run('state.inspect', { key: 'order' })).value, 3);
  assert.equal((await call('trigger.invoke', { id: trigger.id })).error.code, 'INVALID_PARAMETERS');
  const clone = await run('scene.clone', { id: groupId, behaviors: 'internal', offset: [2,0,0] });
  assert.equal((await run('trigger.get', { id: clone.ids[trigger.id] })).definition.source.navigation, clone.ids[first]);
});

test('cancelled plans stay silent, unavailable destinations and stale retries retain diagnostics', async t => {
  const { run, call, connect, mapId, groupId, tick, inspect } = await fixture(t);
  const { id } = await run('navigation.create', binding(groupId, mapId));
  const marker = await run('group.create', { label: 'Tracked', parent: { kind: 'reference', reference: 'headset' } });
  await run('state.create', { key: 'failed', initial: 0 });
  const failure = await run('trigger.create', { source: sourceFor(id, 'unreachable'), actions: [increment('failed')] });
  const retry = await run('trigger.create', { source: sourceFor(id, 'blocked'), actions: [go(id, [1,0,0])] });
  await connect();
  const request = destination => run('action.execute', { actions: [go(id, destination)] });
  await request([20,0,0]);
  await run('action.execute', { actions: [stop(id)] });
  tick(0);
  assert.equal((await run('trigger.inspect', { id: failure.id })).last, null);
  const before = await inspect(id);
  const unavailable = await call('action.execute', { actions: [go(id, { ref: 'entity', id: marker.id })] });
  assert.equal(unavailable.result.error.code, 'TRACKING_UNAVAILABLE');
  tick(100);
  assert.equal((await inspect(id)).requestId, before.requestId);
  await request([20,0,0]);
  tick(200);
  assert.equal((await run('trigger.inspect', { id: failure.id })).last.match.reason, 'outsideBounds');
  assert.equal((await run('state.inspect', { key: 'failed' })).value, 1);
  await request([4,0,0]);
  tick(300);
  await run('scene.create', { type: 'box', collidable: true, position: [2,0,0] });
  tick(400);
  const { last } = await run('trigger.inspect', { id: retry.id });
  assert.equal(last.match.reason, 'mapStale');
  assert.match(JSON.stringify(last), /NAVIGATION_STALE/);
  assert.equal((await inspect(id)).requestId, 3);
});

test('a missing tracked blocker pose cannot certify clearance', async t => {
  const { run, connect, mapId, groupId, tick, inspect } = await fixture(t);
  const door = await run('scene.create', { type: 'box', collidable: true,
    parent: { kind: 'reference', reference: 'headset' } });
  await run('navigation.bake', { ...settings, mapId });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), autoStart: true });
  await connect();
  tick(0);
  const result = await inspect(id);
  assert.equal(result.reason, 'blockerUnavailable');
  assert.equal(result.blockerId, door.id);
  near(result.foot, [0,0,0]);
});

test('timer, navigation and update handlers see preceding effects and respect once and cooldown', async t => {
  const { run, connect, tick, groupId, mapId } = await fixture(t);
  const { id } = await run('navigation.create', binding(groupId, mapId));
  await run('state.create', { key: 'phase', initial: 0 });
  const condition = n => ({ op: 'eq', left: { state: 'phase' }, right: { literal: n } });
  const actions = [increment('phase')];
  await run('trigger.create', { source: { type: 'timer', scope: 'temporary', timer: 'signal' }, actions });
  await run('trigger.create', { source: sourceFor(id, 'arrived'), condition: condition(1), actions, once: true });
  await run('trigger.create', { source: sourceFor(id, 'arrived'), actions, cooldown: 60 });
  await run('trigger.create', { source: { type: 'update' }, condition: condition(3), actions });
  await connect();
  tick(0);
  for (const time of [100,200]) {
    await run('action.execute', { actions: [{ type: 'state.set', key: 'phase', operand: { literal: 0 } }] });
    await run('action.execute', { actions: [{ type: 'timer.create', target: 'signal', delay: 0 }] });
    await run('action.execute', { actions: [go(id, [0,0,0])] });
    tick(time);
    assert.equal((await run('state.inspect', { key: 'phase' })).value, time === 100 ? 4 : 1);
  }
});

test('one sweep snapshot covers every leg across a corner for simultaneous travelers', async () => {
  const waypoints = [[0,0,0],[1,0,0],[1,0,1],[2,0,1]];
  const router = { *plan() { return { found: true, waypoints, length: 3 }; } };
  let samples = 0;
  const calls = [];
  const travel = createNavigationMotion({ acquire: () => ({ ready: Promise.resolve(router) }) },
    () => ({ position: waypoints[0], rotation: [0,0,0,1] }), null, () => {
      samples++;
      return (group, profile, a, b) => {
        calls.push([group, a.toArray(), b.toArray()]);
        if (b.z === 1) return { id: 'door', reason: 'obstruction', fraction: 0.5 };
      };
    });
  const groups = ['a','b'];
  await travel.sync(groups.map(id => ({ id, definition: { ...binding(id, 'court'), autoStart: true,
    destination: waypoints.at(-1), speed: 40 } })), {
    navigationMaps: [{ mapId: 'court', generation: 1, fresh: true, profile: settings.profile }],
    navigationAssets: [{ mapId: 'court', checksum: 'test' }],
  });
  travel.advance(0.1);
  assert.equal(samples, 1);
  for (const id of groups) {
    const result = travel.inspect({ id });
    near(result.foot, [1,0,0.5]);
    assert.equal(result.traveled, 1.5);
    assert.equal(result.remaining, 1.5);
    assert.deepEqual(calls.filter(([group]) => group === id).slice(-2),
      [[id, waypoints[0], waypoints[1]], [id, waypoints[1], waypoints[2]]]);
  }
});

test('a direct visibility action reveals a hidden solid without rebaking', async t => {
  const { run, connect, tick, groupId, mapId, inspect } = await fixture(t);
  const door = await run('scene.create', { type: 'box', visible: false, collidable: true,
    geometry: { width: 1, height: 1, depth: 1 }, position: [2,0.5,0] });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), autoStart: true, speed: 10 });
  await connect();
  tick(0);
  tick(100);
  await run('action.execute', { actions: [{ type: 'entity.setVisible', target: door.id, value: true }] });
  tick(200);
  const result = await inspect(id);
  assert.equal(result.blockerId, door.id);
  near(result.foot, [1.2,0,0]);
});

test('a disconnected destination emits noRoute once and holds the starting pose', async t => {
  const { run, connect, tick, groupId, mapId, inspect } = await fixture(t);
  await run('scene.create', { type: 'box', collidable: true, position: [2,1,0],
    geometry: { width: 0.2, height: 2, depth: 20 } });
  await run('navigation.bake', { ...settings, mapId });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), autoStart: true });
  await run('state.create', { key: 'failures', initial: 0 });
  const trigger = await run('trigger.create', { source: sourceFor(id, 'unreachable'), actions: [increment('failures')] });
  await connect();
  for (let i = 0; i < 150; i++) tick(i * 10);
  const result = await inspect(id);
  assert.equal(result.reason, 'noRoute');
  near(result.foot, [0,0,0]);
  assert.deepEqual((await run('trigger.inspect', { id: trigger.id })).last.match, result.lastTerminal);
  assert.equal((await run('state.inspect', { key: 'failures' })).value, 1);
});

test('point-and-go example shares one offline controller hit and preserves runtime placement on reconnect', async t => {
  const { run, call, connect, mapId, frames, tick, inspect, saved, requests } = await fixture(t);
  const { readFile } = await import('node:fs/promises');
  const example = await readFile(new URL('../examples/point-and-go.json', import.meta.url), 'utf8');
  const [, batch] = JSON.parse(example.replace('<map ID>', mapId));
  const { aliases: { point, marker, trip, rover } } = await run(batch.operation, batch.params);
  createSceneState(limits, { initial: saved() });
  const summary = await run('scene.summary');
  assert.equal(summary.triggers.find(t => t.id === point).source.intersection.type, 'rayPlane');
  await connect();
  const before = requests();
  const press = [{ hand: 'left', button: 4, event: 'press' }];
  const status = () => run('trigger.inspect', { id: point });
  const location = () => run('scene.inspectTransform', { id: marker });
  tick(0, press);
  assert.equal((await status()).lastIntersection.code, 'TRACKING_UNAVAILABLE');
  const matrix = new Matrix4().makeTranslation(2, 1, -2);
  frames.set('leftControllerRay', { status: 'current', matrix });
  tick(10, press);
  assert.equal((await status()).lastIntersection.code, 'NO_INTERSECTION');
  assert.equal((await status()).last, null);
  matrix.makeRotationX(-Math.PI / 4).setPosition(2, 1, -2);
  tick(20, press);
  const { last } = await status();
  assert.equal(last.completed, 3);
  near(last.match.position, [2,0,-3]);
  assert.deepEqual(last.bursts[0].position, last.match.position);
  assert.deepEqual((await inspect(trip)).sampledDestination, last.match.position);
  near((await location()).world.position, last.match.position);
  for (let i = 1; i <= 360; i++) tick(20 + i * 1000 / 72);
  assert.equal((await inspect(trip)).status, 'arrived');
  assert.equal(requests(), before);
  assert.equal((await call('action.execute', { actions: [{ type: 'entity.setPosition', target: rover, position: [0,0,0] }] })).error.code, 'POSITION_OWNED');
  await connect(false);
  near((await location()).world.position, [2,0,-3]);
  await connect();
  near((await location()).world.position, [-2,0,-3]);
});

test('direct placement respects baked geometry and authored edits clear temporary overrides', async t => {
  const { run, call, connect, mapId } = await fixture(t);
  const { id } = await run('scene.create', { type: 'box', collidable: true, position: [3,0,0] });
  const action = { type: 'entity.setPosition', target: id, position: [1,0,0] };
  await run('navigation.bake', { ...settings, mapId });
  await connect();
  assert.equal((await call('action.execute', { actions: [action] })).error.code, 'NAVIGATION_CONFLICT');
  const trigger = await run('trigger.create', { source: { type: 'manual' }, actions: [action] });
  await run('navigation.bake', { ...settings, mapId });
  await run('trigger.invoke', { id: trigger.id });
  const read = () => run('scene.inspectTransform', { id });
  near((await read()).world.position, [1,0,0]);
  await run('scene.update', { id, name: 'Door' });
  near((await read()).world.position, [1,0,0]);
  await run('scene.update', { id, position: [3,0,0] });
  assert.equal((await read()).positionOverride, undefined);
  near((await read()).world.position, [3,0,0]);
});

test('one offline goTo crosses multiple tiles without restarting the group', async t => {
  const { run, connect, mapId, groupId, tick, inspect, requests } = await fixture(t, {
    bounds: { min: [-12,-1,-12], max: [228,4,24] },
  });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), speed: 10 });
  await connect();
  tick(0);
  const before = requests();
  globalThis.fetch.mock.mockImplementation(() => { throw new Error('offline'); });
  await run('action.execute', { actions: [go(id, [60,0,0])] });
  for (let i = 1; i <= 61; i++) {
    tick(i * 100);
    near((await inspect(id)).foot, [Math.min(i, 60),0,0]);
  }
  assert.equal((await inspect(id)).status, 'arrived');
  assert.equal(requests(), before);
});

test('relocation cancels travel, retains yaw-local offset and updates same-batch references', async t => {
  const { run, call, connect, mapId, groupId, tick, inspect } = await fixture(t);
  const pivotOffset = [0,0.4,-0.5];
  await run('scene.update', { id: groupId, position: pivotOffset });
  const { id } = await run('navigation.create', { ...binding(groupId, mapId), pivotOffset, faceRoute: true, autoStart: true });
  const relocate = position => ({ type: 'navigation.relocate', target: id, position });
  await connect();
  for (let ms = 0; ms <= 500; ms += 50) tick(ms);
  assert.equal((await inspect(id)).status, 'moving');
  const action = (...actions) => run('action.execute', { actions });
  assert.equal((await action(relocate({ ref: 'headset' }))).error.code, 'TRACKING_UNAVAILABLE');
  assert.equal((await inspect(id)).status, 'moving');
  assert.equal((await action(relocate([2,0,3]), relocate({ ref: 'entity', id: groupId }))).completed, 2);
  tick(600);
  const held = await inspect(id, true);
  assert.equal(held.status, 'idle');
  assert.equal(held.lastTerminal, undefined);
  assert.equal(held.waypoints, undefined);
  near(held.foot, [2.5,0.4,3]);
  near(held.pivot, [3,0.8,3]);
  assert.equal((await call('action.execute', { actions: [{ ...relocate([0,0,0]), target: groupId }] })).success, false);
  const { id: trigger } = await run('trigger.create', { source: { type: 'manual' },
    actions: [go(id, [1,0,1]), relocate([{ ref: 'random', range: [2,3], seed: 7 },0,3])] });
  await run('trigger.invoke', { id: trigger });
  tick(700);
  const { foot, status } = await inspect(id);
  assert.equal(status, 'idle');
  assert.ok(foot[0] >= 2 && foot[0] < 3);
  await action(go(id, [4,0,3]));
  for (let ms = 750; ms <= 3500; ms += 50) tick(ms);
  near((await inspect(id)).foot, [4,0,3]);
  await connect();
  near((await inspect(id)).foot, [0,0,0]);
});
