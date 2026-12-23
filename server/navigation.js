import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { check, grid, filterFor, initialize, openSurface } from '../client/nav-surface.js';
import { OperationError } from '../client/operations.js';
import { mapOperations as ops } from '../client/nav-schema.js';
import { leaves } from '../client/conditions.js';
import { surfacePayload } from './scene-paths.js';

function validateSettings(s, defs) {
  const unique = names =>
    check(new Set(names).size === names.length, 'Duplicate profile, area, link or obstacle.');
  unique(s.profiles.map(p => p.id));
  unique(['ground', ...(s.areas ?? []).map(a => a.id)]);
  unique((s.links ?? []).map(l => l.id));
  unique((s.obstacles ?? []).map(o => o.physics));
  for (const p of s.profiles) grid(s, p);
  for (const { bounds: b } of s.areas ?? [])
    check(
      b.min.every((x, i) => x < b.max[i]),
      'Invalid area bounds.',
    );
  for (const link of s.links ?? []) {
    check(!link.from.every((v, i) => v === link.to[i]), 'Coincident link endpoints.');
    for (const p of [link.from, link.to])
      check(
        p.every((v, i) => v >= s.bounds.min[i] && v <= s.bounds.max[i]),
        'Link outside map.',
      );
  }
  for (const o of s.obstacles ?? []) {
    const d = defs.physics.get(o.physics)?.definition;
    check(
      d &&
        ['dynamic', 'kinematic'].includes(d.body) &&
        d.colliders.length === 1 &&
        !d.colliders[0].sensor &&
        ['box', 'sphere', 'cylinder', 'capsule'].includes(d.colliders[0].shape),
      'Use one moving nonsensor primitive per obstacle.',
    );
  }
  for (const ref of s.colliders ?? [])
    check(defs.physics.get(ref.physics)?.definition.body === 'fixed', 'Missing fixed collider.');
}
export function validateNavigation(objects, tracks, defs) {
  for (const { definition: d } of defs.navMap.values()) validateSettings(d.settings, defs);
  const driven = new Set(),
    filters = new Map();
  let tileCount = 0;
  for (const { definition: d } of defs.navMap.values()) {
    for (const p of d.settings.profiles) {
      const g = grid(d.settings, p);
      tileCount += g.width * g.depth;
    }
  }
  check(tileCount <= 2048, 'Reduce resident navigation tiles to 2048 across all profiles.');
  for (const { definition: d } of defs.navigation.values()) {
    const o = objects.get(d.target),
      s = defs.navMap.get(d.mapId)?.definition.settings;
    check(
      o?.type === 'group' && !o.parent && Math.hypot(o.rotation[0], o.rotation[2]) < 1e-5,
      'Agents require upright root groups.',
    );
    check(
      !driven.has(d.target) &&
        ![...tracks.values()].some(t => t.targetId === d.target && !['color','model'].includes(t.property)) &&
        !['motion', 'pressable'].some(k => [...defs[k].values()].some(r => r.definition.target === d.target)),
      'Conflicting agent transform owner.',
    );
    if (d.locomotion) {
      check(o.modelId && d.locomotion.idle !== d.locomotion.walk, 'Locomotion requires a model and distinct idle and walk clips.');
      check(![...tracks.values()].some(t => t.targetId === d.target && t.modelClip && t.blend !== 'additive'),
        'Locomotion owns the base model pose. Remove normal model tracks or use additive gestures.');
    }
    driven.add(d.target);
    check(
      s?.profiles.some(p => p.id === d.profile),
      'Unknown agent map or profile.',
    );
    for (const { physics } of s.obstacles ?? []) {
      for (
        let node = objects.get(defs.physics.get(physics).definition.target);
        node;
        node = objects.get(node.parent?.id)
      )
        check(node.id !== d.target, 'An agent cannot carve its own surface.');
    }
    if (d.destination.ref === 'entity') check(objects.has(d.destination.id), 'Unknown pursuit destination.');
    check(!d.pursue || d.destination.ref, 'Pursuit requires an anchor.');
    filterFor(s, d);
    const key = JSON.stringify([d.mapId, d.profile]);
    if (!filters.has(key)) filters.set(key, new Set());
    filters.get(key).add(JSON.stringify([d.exclude, d.costs]));
    check(filters.get(key).size <= 16, 'Limit each crowd to 16 distinct filters.');
  }
  for (const { definition: d } of defs.trigger.values()) {
    if (d.source.type === 'navigation')
      check(defs.navigation.has(d.source.navigation), 'Missing navigation event source.');
    for (const a of leaves(d.actions))
      if (a.type.startsWith('navigation.')) {
        check(defs.navigation.has(a.target), 'Missing agent action target.');
        if (a.anchor?.ref === 'entity') check(objects.has(a.anchor.id), 'Missing pursuit anchor.');
      }
  }
}

function workerBake(input, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./nav-bake.js', import.meta.url), { workerData: input, execArgv: [] });
    const stop = () => {
      void worker.terminate();
    };
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    worker.once('error', reject);
    worker.once('exit', () => {
      signal?.removeEventListener('abort', stop);
      reject(new Error('Bake interrupted.'));
    });
    worker.once('message', m =>
      m.error ? reject(new OperationError('INVALID_PARAMETERS', m.error)) : resolve(m),
    );
  });
}

export function registerNavigation(registry, mutate, current, commit, directory) {
  const memory = new Map();
  const maps = () => current().behaviors.navMap;
  function get({ id }) {
    const row = maps().get(id);
    if (!row) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation surface.');
    return row;
  }
  async function asset(hash) {
    const row = [...maps().values()].find(r => r.definition.hash === hash);
    check(row && /^[a-f0-9]{64}$/.test(hash), 'Unknown surface asset.');
    if (directory) {
      const file = await stat(join(directory, hash)).catch(() => null);
      check(file?.size === row.definition.bytes, 'Surface missing or length mismatch. Bake again.');
    }
    const bytes = directory ? await readFile(join(directory, hash)) : memory.get(hash);
    check(
      bytes && createHash('sha256').update(bytes).digest('hex') === hash,
      'Surface checksum mismatch. Bake again.',
    );
    return bytes;
  }
  async function load(d) {
    const data = JSON.parse(gunzipSync(await asset(d.hash), { maxOutputLength: 32 * 1024 * 1024 }));
    check(data.version === 1, 'Unsupported surface version.');
    return data.profiles;
  }
  let last;
  async function bake({ id, settings }, signal) {
    const old = id ? get({ id }).definition : null;
    check(old || maps().size < 8, 'At most eight saved surfaces.');
    const { objects, terrain, terrainAsset, behaviors, tracks } = current();
    const previous = settings ? undefined : await load(old);
    settings ??= old.settings;
    validateSettings(settings, behaviors);
    check(!terrain || terrainAsset || settings.ground === false, 'Terrain data unavailable.');
    const driven = [...tracks.values()].filter(t => t.property !== 'color').map(t => t.targetId);
    for (const { definition } of behaviors.trigger.values())
      for (const a of leaves(definition.actions)) {
        if (['entity.teleport', 'entity.setPosition', 'entity.setSegment'].includes(a.type)) driven.push(a.target);
      }
    for (const kind of ['physics', 'motion', 'pressable', 'navigation'])
      for (const { definition: d } of behaviors[kind].values()) if (d.body !== 'fixed') driven.push(d.target);
    const { bytes, ...stats } = await workerBake(
      { settings, objects, terrain, terrainAsset, driven, behaviors: { physics: behaviors.physics }, previous },
      signal,
    );
    signal?.throwIfAborted();
    const row = {
      id: id ?? 'surface-' + randomUUID(),
      definition: { settings, generation: (old?.generation ?? 0) + 1, bytes: bytes.length, ...stats },
    };
    const next = new Map(maps()).set(row.id, row);
    validateNavigation(objects, tracks, { ...behaviors, navMap: next });
    if (directory) row[surfacePayload] = bytes;
    try {
      await commit(objects, current().nextId, null, signal, { behaviors: { ...behaviors, navMap: next } });
      if (!directory) memory.set(stats.hash, bytes);
    } finally {
      delete row[surfacePayload];
    }
    return row;
  }
  mutate(ops.bake, bake);
  mutate(ops.rebuild, bake);
  registry.registerDefinition(ops.get, get);
  registry.registerDefinition(ops.list, () => [...maps().values()]);
  mutate(ops.delete, async (params, signal) => {
    get(params);
    const { objects, nextId, behaviors } = current();
    const next = new Map(maps());
    next.delete(params.id);
    await commit(objects, nextId, null, signal, { behaviors: { ...behaviors, navMap: next } });
    return params;
  });
  for (const op of [ops.find, ops.nearest, ops.ray, ops.wall, ops.move, ops.random])
    mutate(op, async options => {
      const d = get({ id: options.mapId }).definition;
      const index = d.settings.profiles.findIndex(p => p.id === options.profile);
      check(index >= 0, 'Unknown profile.');
      if (last?.definition !== d || last.index !== index) {
        await initialize();
        const tiles = (await load(d))[index];
        last?.surface.destroy();
        last = undefined;
        last = { definition: d, index, surface: openSurface(d.settings, d.settings.profiles[index], tiles) };
      }
      return last.surface.query(options, op.name);
    });
  function retire() {
    const rows = [...maps().values()];
    if (last && !rows.some(r => r.definition === last.definition)) {
      last.surface.destroy();
      last = undefined;
    }
    for (const hash of memory.keys()) if (!rows.some(r => r.definition.hash === hash)) memory.delete(hash);
  }
  return { asset, retire };
}
