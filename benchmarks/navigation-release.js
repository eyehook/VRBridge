// Run from the project root. Each child measures one bake and four viewer cases.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';

const [size, spacing] = process.argv.slice(2).map(Number);
const hz = 90;
const ms = n => Number(n.toFixed(4));

async function measure(directory) {
  const bridge = createSceneState({ maxObjects: 128, maxDimension: 10, maxScale: 10 },
    { ...await openSceneStorage(directory), publish() {} });
  async function call(operation, params) {
    const reply = await bridge.execute(operation, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const decks = [];
  if (size === 80) {
    for (const x of [-20,20]) for (const z of [-20,20]) {
      decks.push(await call('scene.create', { type: 'box', position: [x,2.9,z], walkable: true,
        collidable: true, geometry: { width: 10, height: 0.2, depth: 10 } }));
    }
  }
  const door = await call('scene.create', { type: 'box', position: [0,3,0], collidable: true,
    geometry: { width: 0.1, height: 2, depth: 10 } });
  const track = await call('animation.create', { targetId: door.id, property: 'position',
    keyframes: [{ time: 0, value: [0,0,0] }, { time: 1, value: [0,-2,0] }] });
  const groups = [];
  for (let i = 0; i < 8; i++) {
    const group = await call('group.create', { label: 'Agent ' + i, position: [-8,0,i-3.5] });
    await call('scene.create', { type: 'box', parent: { kind: 'group', id: group.id }, position: [0,0.2,0] });
    groups.push(group.id);
  }
  const half = size / 2;
  const start = performance.now();
  const map = await call('navigation.bake', { name: 'Court', resolution: spacing,
    bounds: { min: [-half,-1,-half], max: [half,7,half] },
    profile: { radius: 0.3, height: 1.2, maxSlopeDegrees: 30, maxStep: 0.2, maxDrop: 0.3 } });
  const bakeMs = ms(performance.now() - start), peakKiB = process.resourceUsage().maxRSS;
  const path = join(directory, 'navigation');
  const [file] = await readdir(path);
  const bytes = (await stat(join(path, file))).size;
  assert.equal(bytes, map.byteLength);
  const result = { size, spacing, bakeMs, peakKiB, bytes, columns: map.columnCount, layers: map.layerCount,
    edges: map.edgeCount, cases: [] };
  const ids = [];
  const collections = [];
  const observer = new PerformanceObserver(list => collections.push(...list.getEntries()));
  const trace = process.argv.includes('--trace');
  if (trace) observer.observe({ entryTypes: ['gc'] });
  const original = globalThis.fetch;
  try {
    for (const mode of ['off','one','eight','doors']) {
      const count = mode === 'off' ? 0 : mode === 'one' ? 1 : 8;
      while (ids.length < count) {
        const i = ids.length;
        const binding = await call('navigation.create', { groupId: groups[i], mapId: map.mapId,
          destination: [8,0,i-3.5], speed: 2, arrivalRadius: 0 });
        ids.push(binding.id);
      }
      const scene = new Scene(), render = createSceneRenderer(scene), registry = createRegistry();
      render.registerBehaviors(registry);
      const [snapshot] = bridge.snapshot().next().value;
      let loads = 0;
      globalThis.fetch = async url => {
        loads++;
        return new Response(await bridge.navigationAsset(url.split('/').pop()));
      };
      const begin = performance.now();
      await render(snapshot);
      const loadMs = ms(performance.now() - begin);
      assert.equal(loads, Number(count > 0));
      globalThis.fetch = async () => { throw new Error('Offline'); };
      let triangles = 0;
      scene.traverse(node => {
        if (node.isMesh) triangles += (node.geometry.index ?? node.geometry.attributes.position).count / 3;
      });
      result.triangles = triangles;
      result.staticTriangles = triangles - (groups.length + 1) * 12;
      assert.equal(result.staticTriangles, decks.length * 12);
      async function live(operation, params) {
        const reply = await registry.dispatch({ operation, params });
        assert.ok(reply.success, JSON.stringify(reply.error));
        return reply.result;
      }
      async function action(data) {
        const result = await live('action.execute', { actions: [data] });
        assert.equal(result.completed, 1, JSON.stringify(result.error));
      }
      const seek = time => action({ type: 'animation.seek', target: track.id, time });
      await action({ type: 'animation.pause', target: track.id });
      await seek(0);
      const ticks = [], plans = [];
      let blocked = 0, arrived = 0, worstTick;
      render.tick(0);
      for (let cycle = 0; cycle < 6; cycle++) {
        const request = async () => {
          for (const [i, target] of ids.entries()) await action({ type: 'navigation.goTo', target,
            destination: [cycle % 2 ? -8 : 8,0,i-3.5] });
        };
        await request();
        let planning = count > 0, cost = 0;
        for (let frame = 1; frame <= 10 * hz; frame++) {
          if (mode === 'doors' && frame === 3 * hz) await seek(1);
          if (mode === 'doors' && frame === 5 * hz) {
            for (const id of ids) {
              assert.equal((await live('navigation.inspect', { id })).blockerId, door.id);
              blocked++;
            }
            await seek(0);
            await request();
            planning = true;
            cost = 0;
          }
          const before = performance.now();
          render.tick((cycle * 10 * hz + frame) * 1000 / hz);
          const elapsed = performance.now() - before;
          if (trace && (!worstTick || elapsed > worstTick.elapsed)) {
            worstTick = { before, elapsed, cycle, frame, planning };
          }
          ticks.push(elapsed);
          if (planning) {
            cost += elapsed;
            const states = await Promise.all(ids.map(id => live('navigation.inspect', { id })));
            if (states.every(s => s.status === 'moving')) {
              plans.push(cost);
              planning = false;
            }
          }
        }
        for (const id of ids) {
          assert.equal((await live('navigation.inspect', { id })).status, 'arrived');
          arrived++;
        }
      }
      assert.equal(plans.length, !count ? 0 : mode === 'doors' ? 12 : 6);
      ticks.sort((a,b) => a-b);
      if (trace) {
        await setImmediate();
        await setImmediate();
        const { before, elapsed } = worstTick;
        worstTick.gcOverlapMs = ms(collections.reduce((sum, gc) => sum + Math.max(0,
          Math.min(before + elapsed, gc.startTime + gc.duration) - Math.max(before, gc.startTime)), 0));
      }
      result.cases.push({ mode, loadMs, worstTick, p95: ms(ticks[Math.ceil(ticks.length * 0.95)-1]),
        worst: ms(ticks.at(-1)), maxPlanningTicksMs: plans.length ? ms(Math.max(...plans)) : null, blocked, arrived });
    }
  } finally {
    observer.disconnect();
    globalThis.fetch = original;
  }
  return result;
}

if (size) {
  const directory = await mkdtemp(join(tmpdir(), 'navigation-release-'));
  try { console.log(JSON.stringify(await measure(directory))); }
  finally { await rm(directory, { recursive: true, force: true }); }
} else {
  const runs = [];
  for (const [width, resolution] of [[20,0.25],[80,0.25],[80,0.5]]) {
    for (let run = 1; run <= 3; run++) {
      const output = execFileSync(process.execPath, [process.argv[1], width, resolution], { encoding: 'utf8' });
      runs.push({ run, ...JSON.parse(output) });
    }
  }
  console.log(JSON.stringify({ cpu: cpus()[0].model, node: process.version, hz, simulatedSeconds: 60, runs }, null, 2));
}
