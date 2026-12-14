import { OperationError } from '../client/operations.js';
import { visitBehavior } from './relationships.js';
import { groupParentId } from './hierarchy.js';

function conflict(message) {
  throw new OperationError('NAVIGATION_CONFLICT', message);
}

function validateDestination(destination, objects) {
  if (destination?.kind === 'entity' && !objects.has(destination.id)) {
    throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation destination ' + destination.id);
  }
}

export function validateNavigationAction(action, behaviors, objects) {
  const binding = behaviors.navigation.get(action.target);
  if (!binding) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation binding ' + action.target);
  validateDestination(action.destination, objects);
  return binding.definition;
}

// Validate the final ownership graph in either edit order, including
// hierarchy changes, cloning, draft operations and startup restoration.
export function validateBindings(objects, tracks, behaviors, maps, previous) {
  const owners = new Set();
  for (const { id, definition } of behaviors.navigation.values()) {
    const { groupId, mapId, destination } = definition;
    const root = objects.get(groupId);
    if (!root || root.type !== 'group' || root.parent || Math.hypot(root.rotation[0], root.rotation[2]) > 1e-6) {
      conflict(id + ' requires an upright root group. Check ' + groupId + '.');
    }
    if (!maps.some(m => m.summary.mapId === mapId)) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation map ' + mapId);
    if (owners.has(groupId)) conflict('Only one navigation binding may own ' + groupId);
    owners.add(groupId);
    validateDestination(destination, objects);
    const before = previous?.objects.get(groupId);
    if (before && previous.behaviors.navigation.get(id)?.definition.groupId === groupId &&
        ['position', 'rotation', 'pivot'].some(key => JSON.stringify(root[key]) !== JSON.stringify(before[key]))) {
      conflict('Remove navigation binding ' + id + ' before editing the root pose.');
    }
  }
  if (!owners.size) return;
  for (const { targetId, property } of tracks.values()) {
    if (owners.has(targetId) && property !== 'color') conflict('Navigation owns the transform of ' + targetId + '. Animate a child instead.');
  }
  for (const kind of ['motion', 'pressable']) for (const { definition } of behaviors[kind].values()) {
    if (owners.has(definition.target)) conflict('Navigation cannot share ' + definition.target + ' with a ' + kind + '.');
  }
  for (const object of objects.values()) {
    if (!object.walkable) continue;
    for (let o = object; o; o = objects.get(groupParentId(o))) {
      if (owners.has(o.id)) conflict('Moving support is unsupported. Remove walkable from ' + object.id + '.');
    }
  }
}

export function navigationReferences(behaviors, removed, kind = 'entity') {
  const blocked = [];
  for (const owner of ['navigation', 'trigger']) {
    for (const { id, definition } of behaviors[owner].values()) {
      visitBehavior(owner, definition, (type, object, key, field) => {
        if (type !== kind || !removed.has(object[key])) return;
        if (owner === 'navigation' || type === 'navigation' || field.endsWith('.destination.id')) {
          blocked.push({ kind: owner, id, field });
        }
      });
    }
  }
  return blocked;
}

export function protectReferences(behaviors, removed, kind) {
  const [link] = navigationReferences(behaviors, removed, kind);
  if (link) conflict('Edit or remove ' + link.kind + ' ' + link.id + ' first. Referenced by ' + link.field + '.');
}
