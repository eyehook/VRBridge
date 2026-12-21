import { visitBehavior } from './behavior-links.js';
import { OperationError } from './operations.js';

function instantiate(template, id, placement, now) {
  const keys = new Map();
  function allocate(key) {
    if (!keys.has(key)) keys.set(key, id + '/' + key);
    return keys.get(key);
  }
  const nodes = template.nodes.map((node, index) => ({
    ...node, id: allocate(node.id),
    ...(index ? { parent: { ...node.parent, id: allocate(node.parent.id) } } : placement),
  }));
  const animations = template.animations.map(track => ({
    ...track, id: allocate(track.id), targetId: allocate(track.targetId),
    ...(track.playerId && { playerId: allocate(track.playerId) }),
    playback: { ...track.playback, anchor: now },
  }));
  const behaviors = structuredClone(template.behaviors);
  for (const [kind, rows] of Object.entries(behaviors)) {
    for (const row of rows) {
      if (kind === 'state') row.owner.id = keys.get(row.owner.id);
      else row.id = allocate(row.id);
      if (kind === 'trigger' || kind === 'timer') row.spawn = id;
    }
  }
  for (const [kind, rows] of Object.entries(behaviors)) {
    for (const row of rows) visitBehavior(kind, row.definition, (type, object, field) => {
      if (type !== 'state' && keys.has(object[field])) object[field] = keys.get(object[field]);
    });
  }
  const summary = { id, assemblyId: template.id, revision: template.revision, lifecycle: 'live', ...placement };
  return { summary, nodes, animations, behaviors, components: Object.fromEntries(keys) };
}

export function createSpawning(meshes, textures, install, uninstall, refresh, models) {
  const live = new Map();
  const history = [], createMs = [], retireMs = [];
  function sample(series, start) {
    if (series.length === 64) series.shift();
    series.push(performance.now() - start);
  }
  const totals = { created: 0, retired: 0, failed: 0, peak: 0, discarded: 0, hits: 0, crossings: 0, errors: 0 };
  function record(event) {
    if (history.length === 64) history.shift();
    history.push(event);
  }
  function observe(kind, trigger, match) {
    const target = match?.id?.split('/')[0];
    const id = kind === 'hits' && live.has(target) ? target : trigger?.spawn ?? target;
    const copy = live.get(id);
    if (!copy && kind !== 'discarded') return;
    totals[kind]++;
    if (copy) copy.metrics[kind]++;
    const event = { kind, ...(id && { id }), ...(trigger?.id && { trigger: trigger.id }) };
    if (kind === 'errors') {
      event.code = match.code;
      event.message = match.message;
      copy.metrics.lastError = { ...match };
    }
    if (kind === 'hits') Object.assign(event, { volume: match.id, position: match.position });
    if (kind === 'crossings') Object.assign(event, { key: match.key, direction: match.direction, value: match.value });
    record(event);
  }
  let catalog = new Map(), assets = new Map(), limits;
  let sequence = 0, created = 0, frame;
  async function load({ assemblies = [], spawnLimits }, signal) {
    const next = new Map(), pending = [];
    function preload(cache, key) {
      if (!key || next.has(key)) return;
      const lease = cache.acquire(key);
      const entry = { lease };
      next.set(key, entry);
      pending.push(lease.ready.then(value => { entry.value = value; }, error => { entry.error = error; }));
    }
    try {
      for (const template of assemblies) for (const node of template.nodes) {
        preload(models, node.modelId);
        preload(meshes, node.meshId);
        preload(textures, node.material?.textureId);
      }
      await Promise.all(pending);
      signal?.throwIfAborted();
    } catch (error) {
      for (const asset of next.values()) asset.lease.release();
      throw error;
    }
    for (const asset of assets.values()) asset.lease.release();
    assets = next;
    catalog = new Map(assemblies.map(template => [template.id, template]));
    limits = spawnLimits;
  }

  function asset(key) {
    if (!key) return;
    const entry = assets.get(key);
    if (!entry?.value) throw new Error('Unavailable assembly asset ' + key + ': ' + (entry?.error?.message ?? 'missing'));
    return entry.value;
  }

  function spawn(action, now) {
    const start = performance.now();
    try {
      const id = create(action, now);
      sample(createMs, start);
      totals.created++;
      totals.peak = Math.max(totals.peak, live.size);
      return id;
    } catch (error) {
      totals.failed++;
      record({ kind: 'failed', assemblyId: action.target, code: error.code, message: error.message });
      throw error;
    }
  }

  function create({ target, position, rotation = [0, 0, 0, 1], scale = 1 }, now) {
    const template = catalog.get(target);
    if (!template) throw new OperationError('ASSEMBLY_NOT_FOUND', 'Unknown assembly ' + target);
    const count = [...live.values()].filter(copy => copy.summary.assemblyId === target).length;
    if (live.size >= limits.live || count >= limits.perAssembly || created >= limits.perFrame) {
      throw new OperationError('SPAWN_CAPACITY', 'Live, per-assembly or frame spawn budget exhausted.');
    }
    const size = template.nodes.length + template.animations.length +
      Object.values(template.behaviors).reduce((n, rows) => n + rows.length, 0);
    if (size > 512) throw new OperationError('SPAWN_CAPACITY', 'A copy supports at most 512 components.');
    const id = 'spawn-' + ++sequence;
    let copy;
    try {
      const length = Math.hypot(...rotation);
      if (Math.abs(length - 1) > 0.001) throw new Error('Expected a unit quaternion.');
      copy = instantiate(template, id, { position, rotation: rotation.map(v => v / length), scale }, now);
      copy.refs = template.refs ?? [];
      copy.metrics = { hits: 0, crossings: 0, discarded: 0, errors: 0 };
      install(copy, asset);
      live.set(id, copy);
      refresh();
      created++;
      return id;
    } catch (error) {
      if (copy) {
        live.delete(id);
        uninstall(copy);
        refresh();
      }
      throw new OperationError('SPAWN_INITIALIZATION_FAILED', error.message);
    }
  }

  function get(id) {
    const copy = live.get(id);
    if (!copy) throw new OperationError('SPAWN_NOT_FOUND', 'No live copy has ID ' + id);
    return copy;
  }

  function retire(id, reason = 'explicit', dependency, deferRefresh = false) {
    const start = performance.now();
    const copy = get(id);
    live.delete(id);
    uninstall(copy);
    totals.retired++;
    record({ kind: 'retired', id, assemblyId: copy.summary.assemblyId, revision: copy.summary.revision,
      reason, ...(dependency && { dependency }) });
    if (!deferRefresh) {
      refresh();
      sample(retireMs, start);
    }
  }

  function list({ assemblyId, after, limit = 16 }) {
    if (after && !/^spawn-[1-9]\d*$/.test(after)) throw new OperationError('INVALID_PARAMETERS', 'Use next from spawn.list.');
    const rows = [...live.values()].map(copy => copy.summary).filter(row =>
      (!assemblyId || row.assemblyId === assemblyId) && (!after || Number(row.id.slice(6)) > Number(after.slice(6))));
    return { items: rows.slice(0, limit), ...(rows.length > limit && { next: rows[limit - 1].id }) };
  }

  function inspect({ id, components }, read) {
    const copy = get(id);
    const state = (copy.behaviors.state ?? []).map(({ id: key, owner }) =>
      ({ owner: owner.id, key, value: read(key, owner) }));
    return { ...copy.summary, state, metrics: copy.metrics, ...(components && { components: copy.components }) };
  }

  return { spawn, retire, list, inspect, load, live, observe,
    hasTemplate: id => catalog.has(id),
    stats: () => ({ source: 'runtime', active: live.size, ...totals,
      createMs: [...createMs], retireMs: [...retireMs], history: structuredClone(history) }),
    begin(time) {
      if (frame !== undefined && time <= frame) return false;
      frame = time;
      created = 0;
      return true;
    },
    reset() {
      for (const copy of live.values()) uninstall(copy);
      live.clear();
      history.length = createMs.length = retireMs.length = 0;
      for (const key of Object.keys(totals)) totals[key] = 0;
      created = 0;
      frame = undefined;
    },
  };
}
