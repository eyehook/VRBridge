import { packInstances } from '../client/instance-format.js';

// Keep only the final placements and behavior table. Repeated regeneration
// must not accumulate a full binary payload for every step of a draft.
export function collectChanges() {
  const changes = [];
  const edited = {};
  let behavior, library;
  function publish(change) {
    if (change.type === 'scene.transaction') {
      for (const item of change.changes) publish(item);
    } else if (change.type === 'scene.assemblies') {
      library = change;
    } else if (change.type === 'scene.behaviors') {
      behavior = change.behaviors;
      for (const [kind, id] of Object.entries(change.edited ?? {})) (edited[kind] ??= []).push(id);
    } else if (change.type !== 'scene.instances') {
      if (change.type === 'scene.clear') {
        changes.length = 0;
        behavior = library = undefined;
      }
      changes.push(change);
    }
  }
  function finish(before, next) {
    const buffers = [];
    for (const [id, collection] of next.collections) {
      if (before.collections.get(id) === collection) continue;
      const object = next.objects.get(id);
      const bytes = packInstances(collection.rows);
      if (bytes.length) buffers.push(bytes);
      changes.push({ type: 'scene.upsert', object, resetInstances: true, length: bytes.length });
    }
    if (library) changes.push(library);
    if (behavior) changes.push({ type: 'scene.behaviors', behaviors: behavior, edited });
    return { changes, binary: buffers.length ? Buffer.concat(buffers) : undefined };
  }
  return { publish, finish };
}
