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

function copyBehaviors(original, ids, externalReferences) {
  const selected = [];
  // Select owners before remapping so forward trigger links and cycles survive.
  for (const kind of ['volume', 'motion', 'pressable', 'control', 'navigation', 'trigger']) {
    for (const { id, definition } of original[kind].values()) {
      let owned = false;
      visitBehavior(kind, definition, (type, obj, key, field) => {
        if (kind === 'navigation' && field !== 'groupId') return;
        if (type === 'state' || type === 'trigger') return;
        if (ids.has(obj[key]) && (kind !== 'trigger' || field.startsWith('source.') ||
            definition.source.type === 'manual')) owned = true;
      });
      if (!owned) continue;
      ids.set(id, kind + '-' + randomUUID());
      selected.push({ id, kind, definition });
    }
  }
  const result = { ...original };
  const external = new Set();
  for (const { id, kind, definition } of selected) {
    const copy = structuredClone(definition);
    visitBehavior(kind, copy, (type, obj, key, field) => {
      if (type === 'sound' || type === 'navigationMap') return; // Clones share catalog assets.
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
  return { behaviors: selected.length ? result : original, external: [...external] };
}

export function planClone(state, root, params, parentFrame, limits) {
  const { offset = [0, 0, 0], label, animations, behaviors, externalReferences } = params;
  if (label && root.type !== 'group') reject('Only a group clone accepts a label.');
  const scope = [root.id, ...descendants(state.objects, root.id)];
  capacity(state.objects.size + scope.length, limits.maxObjects, 'object');
  let counter = state.nextId;
  const ids = new Map(scope.map(id => [id, 'object-' + ++counter]));
  const objects = new Map(state.objects);
  const collections = new Map(state.collections);
  const labels = new Set([...objects.values()].map(o => o.label));
  const copies = [];
  for (const id of scope) {
    const source = objects.get(id);
    const copy = structuredClone(source);
    copy.id = ids.get(id);
    if (id === root.id) {
      const delta = new Vector3().fromArray(offset).applyMatrix3(new Matrix3().setFromMatrix4(invertFrame(parentFrame)));
      copy.position = delta.add(new Vector3().fromArray(source.position)).toArray();
    } else copy.parent.id = ids.get(source.parent.id);
    if (copy.type === 'group') {
      if (id === root.id && label) copy.label = label;
      else {
        let n = 1;
        do { copy.label = source.label.slice(0, 105).trimEnd() + ' copy ' + n++; } while (labels.has(copy.label));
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
    for (const track of saveAnimations(state.tracks)) {
      if (!ids.has(track.targetId)) continue;
      ids.set(track.id, randomUUID());
      if (track.syncId && !ids.has(track.syncId)) ids.set(track.syncId, randomUUID());
      added.push({ ...track, id: ids.get(track.id), targetId: ids.get(track.targetId),
        ...(track.syncId ? { syncId: ids.get(track.syncId) } : {}) });
    }
  }
  const fresh = restoreAnimations(added, copies, state.paths);
  const links = behaviors === 'internal' ? copyBehaviors(state.behaviors, ids, externalReferences)
    : { behaviors: state.behaviors, external: [] };
  return { objects, copies, collections, counter, tracks: new Map([...state.tracks, ...fresh]),
    fresh: [...fresh.values()], behaviors: links.behaviors,
    result: { id: ids.get(root.id), ids: Object.fromEntries(ids), external: links.external } };
}
