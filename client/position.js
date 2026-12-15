import { Vector3 } from 'three';
import { OperationError } from './operations.js';
import { worldPosition } from './api-schema.js';

export function validatePlane(expression) {
  if (expression?.type !== 'rayPlane') return;
  const length = Math.hypot(...expression.plane.normal);
  if (!Number.isFinite(length) || length < 1e-12) {
    throw new OperationError('INVALID_PARAMETERS', 'Plane normal must have finite length of at least 1e-12.');
  }
  return length;
}

export function resolvePosition(e, resolve, match, field = 'position', hand) {
  function fail(code, message) {
    throw new OperationError(code, field + ' (' + (e.ref ?? e.type ?? e.relativeTo ?? 'literal') + '): ' + message);
  }
  function frame(anchor) {
    const matrix = resolve(anchor);
    if (!matrix) fail('TRACKING_UNAVAILABLE', 'No current frame for ' + (anchor.id ?? anchor.reference));
    return matrix;
  }
  let point;
  if (Array.isArray(e)) point = e;
  else if (e.ref === 'contactPosition') {
    if (!match?.position) fail('CONTACT_UNAVAILABLE', 'This event has no hit.');
    point = match.position.slice();
  } else if (e.ref === 'entityPosition') {
    point = new Vector3().setFromMatrixPosition(frame({ kind: 'entity', id: e.target })).toArray();
  } else if (e.relativeTo) {
    point = new Vector3().fromArray(e.offset).applyMatrix4(frame({ kind: 'reference', reference: e.relativeTo })).toArray();
  } else {
    const length = validatePlane(e);
    const reference = (e.ray?.source ?? hand + 'Controller') + 'Ray';
    const matrix = frame({ kind: 'reference', reference });
    const origin = new Vector3().setFromMatrixPosition(matrix);
    const direction = new Vector3(0, 0, -1).transformDirection(matrix);
    const normal = new Vector3().fromArray(e.plane.normal).divideScalar(length);
    const denominator = direction.dot(normal);
    if (Math.abs(denominator) < 1e-9) fail('NO_INTERSECTION', 'Ray parallel to plane.');
    const distance = new Vector3().fromArray(e.plane.point).sub(origin).dot(normal) / denominator;
    if (distance < 0) fail('NO_INTERSECTION', 'Plane behind ray origin.');
    if (distance > e.maxDistance) fail('OUT_OF_RANGE', 'Hit exceeds maxDistance.');
    point = origin.addScaledVector(direction, distance).toArray();
  }
  if (!point.every(x => Number.isFinite(x) && Math.abs(x) <= worldPosition.items.maximum)) {
    fail('POSITION_OUT_OF_BOUNDS', 'Expected finite world coordinates within ±1000000 meters.');
  }
  return point;
}
