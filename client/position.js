import { Quaternion, Vector3 } from 'three';
import { OperationError } from './operations.js';
import { worldPosition } from './position-schema.js';

export function validatePlane(expression) {
  if (expression?.type !== 'rayPlane') return;
  const length = Math.hypot(...expression.plane.normal);
  if (!Number.isFinite(length) || length < 1e-12) {
    throw new OperationError('INVALID_PARAMETERS', 'Plane normal must have finite length of at least 1e-12.');
  }
  return length;
}

export function resolvePosition(e, resolve, { match, field = 'position', hand, cast } = {}) {
  function fail(code, message) {
    throw new OperationError(code, field + ' (' + (e.ref ?? e.type ?? 'literal') + '): ' + message);
  }
  function frame(anchor) {
    const matrix = resolve(anchor);
    if (!matrix && anchor.ref === 'markedPosition') fail('MARK_UNAVAILABLE', 'No confirmed spatial mark.');
    if (!matrix) fail('TRACKING_UNAVAILABLE', 'No current frame for ' + (anchor.id ?? anchor.ref));
    return matrix;
  }
  let point;
  if (Array.isArray(e)) point = e;
  else if (e.ref === 'contactPosition') {
    if (!match?.position) fail('CONTACT_UNAVAILABLE', 'This event has no hit.');
    point = match.position.slice();
  } else if (e.ref) {
    const matrix = frame(e);
    const pivot = new Vector3().setFromMatrixPosition(matrix);
    if (e.offset) {
      const rotation = new Quaternion();
      matrix.decompose(pivot, rotation, new Vector3());
      pivot.add(new Vector3().fromArray(e.offset).applyQuaternion(rotation));
    }
    point = pivot.toArray();
  } else if (e.type === 'cast') {
    const result = cast(e);
    if (result.unavailable.length) fail('TRACKING_UNAVAILABLE', 'Cast has unavailable volumes.');
    if (!result.hit) fail('NO_INTERSECTION', 'No volume hit in ' + e.set);
    point = result.hit.position;
  } else {
    const length = validatePlane(e);
    const controller = e.ray?.source ?? hand + 'Controller';
    const reference = e.ray?.pose === 'grip' ? controller : controller + 'Ray';
    const matrix = frame({ ref: reference });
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
