import { createParentFrame } from '../client/parenting.js';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { primitive } from '../client/primitive.js';
import { OperationError } from '../client/operations.js';

const origin = [0, 0, 0];

export function hierarchyIssue(objects) {
  const labels = new Set();
  for (const entity of objects.values()) {
    if (entity.type === 'group') {
      if (labels.has(entity.label)) return 'Group labels must be unique.';
      labels.add(entity.label);
    }
    const visited = new Set([entity.id]);
    let parentId = groupParentId(entity);
    while (parentId) {
      const parent = objects.get(parentId);
      if (parent?.type !== 'group') return 'A parent must be an existing group.';
      if (visited.has(parentId)) return 'A group cannot contain itself or an ancestor.';
      visited.add(parentId);
      parentId = groupParentId(parent);
    }
  }
}

export function entityMatrix(entity, evaluator, tracks, now, parentWorld) {
  evaluator.evaluate(entity, tracks, now, parentWorld);
  return new Matrix4().compose(evaluator.geometryPosition(entity.pivot), evaluator.rotation, evaluator.scale);
}

export const groupParentId = entity => entity.parent?.kind === 'group' ? entity.parent.id : undefined;

const effectiveFrame = createParentFrame();
const unit = new Vector3(1, 1, 1);
const up = new Vector3(0, 1, 0);

export function parentMatrix(relationship, groupWorld, groupPivot, snapshot) {
  if (!relationship) return new Matrix4();
  const mode = relationship.orientationInheritance;
  if (relationship.kind === 'group') {
    const matrix = groupWorld(relationship.id);
    const angle = snapshot?.groupHeadings.get(relationship.id);
    return effectiveFrame(matrix, mode, {}, undefined, groupPivot(relationship.id), angle);
  }
  const pose = snapshot?.[relationship.reference];
  if (!pose || pose.status === 'unavailable' || !pose.position || !pose.orientation) {
    throw new OperationError('TRACKING_UNAVAILABLE', `${relationship.reference} parenting pose is unavailable.`);
  }
  const rotation = new Quaternion();
  if (mode === 'yaw') rotation.setFromAxisAngle(up, pose.yaw);
  if (mode === 'full') rotation.fromArray(pose.orientation);
  return new Matrix4().compose(new Vector3().fromArray(pose.position), rotation, unit);
}

export function worldMatrix(entity, objects, evaluator, tracksFor, now, snapshot) {
  const frame = parentMatrix(entity.parent,
    id => worldMatrix(objects.get(id), objects, evaluator, tracksFor, now, snapshot),
    id => objects.get(id).pivot, snapshot);
  const local = entityMatrix(entity, evaluator, tracksFor(entity.id), now, frame);
  const offset = snapshot?.pressableOffsets?.get(entity.id);
  if (offset) {
    const { elements } = local;
    local.setPosition(elements[12] + offset[0], elements[13] + offset[1], elements[14] + offset[2]);
  }
  return frame.multiply(local);
}

export function invertFrame(matrix) {
  const inverse = matrix.clone().invert();
  if (!inverse.elements.every(Number.isFinite) || inverse.elements[15] === 0) {
    throw new OperationError('INVALID_PARAMETERS', 'The parent transform cannot be inverted.');
  }
  return inverse;
}

export function orthogonalTransform(matrix) {
  const x = new Vector3().setFromMatrixColumn(matrix, 0);
  const y = new Vector3().setFromMatrixColumn(matrix, 1);
  const z = new Vector3().setFromMatrixColumn(matrix, 2);

  // Orthogonalize the basis in axis order to drop shear while preserving positive scales.
  const sx = x.length();
  x.normalize();
  y.addScaledVector(x, -y.dot(x));
  const sy = y.length();
  y.normalize();
  const normal = new Vector3().crossVectors(x, y).normalize();
  const scale = new Vector3(sx, sy, z.dot(normal));
  const rotation = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, normal)).normalize();
  return { rotation, scale };
}

export function changeParent(entity, parent, oldWorld, parentWorld, evaluator, tracks, now) {
  const local = oldWorld.clone().premultiply(invertFrame(parentWorld));
  const position = new Vector3().fromArray(entity.pivot ?? origin).applyMatrix4(local);
  const { rotation, scale } = orthogonalTransform(local);
  const rebuilt = new Matrix4().compose(new Vector3().setFromMatrixPosition(local), rotation, scale);
  if (local.elements.some((value, i) => Math.abs(value - rebuilt.elements[i]) > 1e-6 * Math.max(1, Math.abs(value))) ||
      (entity.type === 'group' && (Math.abs(scale.x - scale.y) > 1e-6 || Math.abs(scale.x - scale.z) > 1e-6))) {
    throw new OperationError('INVALID_PARAMETERS', 'Cannot preserve this transform without shear or nonuniform group scale.');
  }

  // Remove the contributions at this playhead to recover the new authored transform.
  evaluator.evaluate({ position: origin, rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, tracks, now);
  position.sub(evaluator.position);
  scale.divide(evaluator.scale);
  const delta = evaluator.rotation.clone().invert();
  if (tracks.some(track => track.property === 'rotation' && ['world', 'parent'].includes(track.space))) rotation.premultiply(delta);
  else rotation.multiply(delta);
  const result = {
    ...entity, position: position.toArray(), rotation: rotation.normalize().toArray(),
    scale: entity.type === 'group' ? scale.x : scale.toArray(),
  };
  if (parent) result.parent = parent;
  else delete result.parent;
  return result;
}

export async function groupBounds(roots, objects, collections, matrixFor, meshBounds, signal) {
  const bounds = new Box3();
  const pending = [...roots];
  const meshBoxes = new Map();
  const source = new Box3();
  const instance = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  while (pending.length) {
    signal?.throwIfAborted();
    const entity = pending.pop();
    if (entity.type === 'group') {
      for (const child of objects.values()) if (groupParentId(child) === entity.id) pending.push(child);
      continue;
    }
    const matrix = matrixFor(entity);
    let local;
    if (entity.light) {
      bounds.expandByPoint(position.setFromMatrixPosition(matrix));
      continue;
    } else if (entity.particles) {
      const shape = entity.particles.spawnShape;
      const half = position.set(shape.radius ?? (shape.width ?? 0) / 2,
        (shape.height ?? 0) / 2, shape.radius ?? (shape.depth ?? 0) / 2);
      local = new Box3(half.clone().negate(), half);
    } else if (entity.meshId) {
      local = meshBoxes.get(entity.meshId);
      if (!local) {
        local = await meshBounds(entity.meshId);
        if (!local) throw new OperationError('MESH_NOT_FOUND', 'An entity mesh is unavailable for computing group bounds.');
        meshBoxes.set(entity.meshId, local);
      }
    } else {
      const geometry = primitive[entity.type](entity.geometry);
      geometry.computeBoundingBox();
      local = geometry.boundingBox;
      geometry.dispose();
    }
    if (entity.type === 'instanced') {
      for (const row of collections.get(entity.id).rows.values()) {
        instance.compose(position.fromArray(row.position), rotation.fromArray(row.rotation), scale.fromArray(row.scale));
        bounds.union(source.copy(local).applyMatrix4(instance.premultiply(matrix)));
      }
    } else bounds.union(source.copy(local).applyMatrix4(matrix));
  }
  return bounds;
}
