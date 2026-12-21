import { stateDefinitions, stateId } from '../client/scene-state.js';
import { randomUUID } from 'node:crypto';
import { Vector3, Matrix3 } from 'three';
import { OperationError } from '../client/operations.js';
import { behaviorCollections } from '../client/behavior-schema.js';
import { maxSceneParticleCapacity } from '../client/particle-schema.js';
import { maxLights } from '../client/lighting-schema.js';
import { restoreAnimations, saveAnimations } from './animation.js';
import { descendants, visitBehavior } from './relationships.js';
import { invertFrame } from './hierarchy.js';

function reject(message) { throw new OperationError('INVALID_PARAMETERS', message); }
function capacity(used, limit, kind) {
  if (used > limit) throw new OperationError('OBJECT_LIMIT', `Clone exceeds the ${kind} limit of ${limit}.`);
}

function copyBehaviors(original, ids, externalReferences, source, allocate) {
  const selected = [];
  // Select owners before remapping so forward trigger links and cycles survive.
  for (const kind of ['volume', 'physics', 'motion', 'pressable', 'control', 'navigation', 'timer', 'trigger']) {
    for (const { id, definition } of (source ?? original)[kind].values()) {
      let owned = Boolean(source);
      if (!source) visitBehavior(kind, definition, (type, obj, key, field) => {
        if (type === 'state' || type === 'trigger') return;
        if (kind === 'navigation' && field !== 'target') return;
        if (ids.has(obj[key]) && (kind !== 'trigger' || field.startsWith('source.') ||
            definition.source.type === 'manual')) owned = true;
      });
      if (!owned) continue;
      ids.set(id, allocate(kind));
      selected.push({ id, kind, definition });
    }
  }
  const result = { ...original };
  for (const row of (source ?? original).state.values()) {
    if (!row.owner || !ids.has(row.owner.id)) continue;
    if (result.state === original.state) result.state = new Map(original.state);
    const owner = { ref: 'entity', id: ids.get(row.owner.id) };
    result.state.set(stateId(row.id, owner), { ...row, owner, generation: randomUUID() });
  }
  capacity(result.state.size, stateDefinitions.list.maxItems, 'state');
  const external = new Set();
  for (const { id, kind, definition } of selected) {
    const copy = structuredClone(definition);
    visitBehavior(kind, copy, (type, obj, key, field) => {
      if (type === 'sound' || type === 'navMap') return; // Clones share catalog assets.
      // The subsequent entity visit remaps the owner, never the state key.
      if (type === 'state' && obj.owner) return;
      const value = obj[key];
      if (type !== 'state' && ids.has(value)) obj[key] = ids.get(value);
      else {
        if (externalReferences === 'reject') reject(`${id}.${field} references external ${type} ${value}.`);
        external.add(type + ':' + value);
      }
    });
    if (result[kind] === original[kind]) result[kind] = new Map(original[kind]);
    const key = ids.get(id);
    result[kind].set(key, { id: key, definition: copy });
    capacity(result[kind].size, behaviorCollections[kind].list.maxItems, kind);
  }
  return { behaviors: selected.length || result.state !== original.state ? result : original, external: [...external] };
}

const freshId = kind => kind === 'animation' || kind === 'sync' ? randomUUID() : kind + '-' + randomUUID();

export function planClone(state, root, params, parentFrame, limits, source, localKey) {
  const allocate = localKey ?? freshId;
  const { offset = [0, 0, 0], label, animations, behaviors, externalReferences } = params;
  if (label && root.type !== 'group') reject('Only a group clone accepts a label.');
  const scope = source ? [...source.objects.keys()] : [root.id, ...descendants(state.objects, root.id)];
  capacity(state.objects.size + scope.length, limits.maxObjects, 'object');
  let counter = state.nextId;
  const ids = new Map(scope.map(id => [id, localKey ? localKey('node') : 'object-' + ++counter]));
  const objects = new Map(state.objects);
  const collections = new Map(state.collections);
  const labels = new Set([...objects.values()].map(o => o.label));
  const copies = [];
  for (const id of scope) {
    const original = (source?.objects ?? objects).get(id);
    const copy = structuredClone(original);
    copy.id = ids.get(id);
    if (id === root.id) {
      const delta = new Vector3().fromArray(offset).applyMatrix3(new Matrix3().setFromMatrix4(invertFrame(parentFrame)));
      copy.position = delta.add(new Vector3().fromArray(original.position)).toArray();
    } else copy.parent.id = ids.get(original.parent.id);
    if (copy.type === 'group' && !localKey) {
      if (id === root.id && label) copy.label = label;
      else {
        let n = 1;
        do { copy.label = original.label.slice(0, 105).trimEnd() + ' copy ' + n++; } while (labels.has(copy.label));
      }
      labels.add(copy.label);
    }
    if (collections.has(id)) {
      const original = collections.get(id);
      if (original.unavailable) reject('Restore missing scatter terrain before cloning.');
      // Row updates replace the map. Collections never edit shared rows in place.
      collections.set(copy.id, { ...original });
    }
    objects.set(copy.id, copy);
    copies.push(copy);
  }
  const rows = [...objects.values()];
  capacity(rows.filter(o => o.light).length, maxLights, 'light');
  capacity(rows.reduce((n, o) => n + (o.particles?.capacity ?? 0), 0), maxSceneParticleCapacity, 'particle');
  if (rows.reduce((n, o) => n + (o.instanceCount ?? 0), 0) > (limits.maxInstances ?? 100000)) {
    throw new OperationError('INSTANCE_LIMIT', 'Clone exceeds scene instance capacity.');
  }
  const added = [];
  if (animations) {
    for (const track of saveAnimations(source?.tracks ?? state.tracks)) {
      if (!ids.has(track.targetId)) continue;
      ids.set(track.id, allocate('animation'));
      if (track.playerId && !ids.has(track.playerId)) ids.set(track.playerId, allocate('sync'));
      added.push({ ...track, id: ids.get(track.id), targetId: ids.get(track.targetId),
        ...(track.playerId ? { playerId: ids.get(track.playerId) } : {}) });
    }
  }
  const fresh = restoreAnimations(added, copies, state.paths);
  const links = behaviors === 'internal' ? copyBehaviors(state.behaviors, ids, externalReferences, source?.behaviors, allocate)
    : { behaviors: state.behaviors, external: [] };
  return { objects, copies, collections, counter, tracks: new Map([...state.tracks, ...fresh]),
    fresh: [...fresh.values()], behaviors: links.behaviors,
    result: { id: ids.get(root.id), ids: Object.fromEntries(ids), external: links.external } };
}
