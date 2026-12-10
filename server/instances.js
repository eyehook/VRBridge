import { OperationError } from '../client/operations.js';

const identity = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

export function prepareInstance(changes, previous = identity) {
  const { position, rotation, scale } = { ...previous, ...changes };
  const length = Math.hypot(...rotation);
  if (Math.abs(length - 1) > 0.001) {
    throw new OperationError('INVALID_PARAMETERS', 'Instance rotation must be a unit quaternion [x, y, z, w].');
  }
  return {
    position: position.map(Math.fround),
    rotation: changes.rotation ? rotation.map(value => Math.fround(value / length)) : rotation,
    scale: scale.map(Math.fround),
  };
}

export function selectInstances(rows, ids) {
  const selected = new Map();
  for (const id of ids) {
    if (selected.has(id)) throw new OperationError('INVALID_PARAMETERS', 'Instance IDs must be unique within a batch.');
    if (!rows.has(id)) throw new OperationError('INSTANCE_NOT_FOUND', `No instance has ID ${id} in this collection.`);
    selected.set(id, rows.get(id));
  }
  return selected;
}
