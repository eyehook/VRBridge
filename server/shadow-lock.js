import { leaves } from '../client/conditions.js';
import { OperationError } from '../client/operations.js';

export function* lineage(objects, id) {
  for (let o = objects.get(id); o; o = o.parent?.kind === 'group' ? objects.get(o.parent.id) : null) yield o;
}

export function projectionOwner(objects, target) {
  for (const o of objects.values()) {
    if (o.light?.shadow?.mode !== 'baked') continue;
    for (const node of lineage(objects, o.id)) if (node.id === target) return o.id;
  }
}

export function drivers({ tracks, behaviors }) {
  const movement = new Map(),
    visibility = new Set();
  for (const track of tracks.values()) {
    if (track.property !== 'color') movement.set(track.targetId, 'animation ' + track.id);
  }
  for (const kind of ['motion', 'pressable', 'navigation', 'physics']) {
    for (const { id, definition } of behaviors[kind].values()) {
      if (kind !== 'physics' || ['dynamic', 'releasable'].includes(definition.body))
        movement.set(definition.target, kind + ' ' + id);
    }
  }
  for (const { id, definition } of behaviors.trigger.values()) {
    for (const action of leaves(definition.actions)) {
      if (['entity.teleport', 'entity.setPosition'].includes(action.type))
        movement.set(action.target, 'trigger ' + id);
      if (action.type === 'entity.setVisible') visibility.add(action.target);
    }
  }
  return { movement, visibility };
}

export function checkProjection(objects, lightId, movement) {
  for (const node of lineage(objects, lightId)) {
    const driver = node.parent?.kind === 'reference' ? 'tracking' : movement.get(node.id);
    if (driver)
      throw new OperationError(
        'POSITION_OWNED',
        'Baked light ' +
          lightId +
          ' locks ' +
          node.id +
          '. Remove ' +
          driver +
          ' or detach the baked map first.',
      );
  }
}

export function validateLocks(objects, tracks, behaviors) {
  let active;
  for (const o of objects.values()) {
    if (o.light?.shadow?.mode !== 'baked') continue;
    active ??= drivers({ tracks, behaviors });
    checkProjection(objects, o.id, active.movement);
  }
}
