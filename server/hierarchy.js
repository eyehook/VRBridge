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
    let parentId = entity.parentId;
    while (parentId) {
      const parent = objects.get(parentId);
      if (parent?.type !== 'group') return 'A parent must be an existing group.';
      if (visited.has(parentId)) return 'A group cannot contain itself or an ancestor.';
      visited.add(parentId);
      parentId = parent.parentId;
    }
  }
}

export function entityMatrix(entity, evaluator, tracks, now, parentWorld) {
  evaluator.evaluate(entity, tracks, now, parentWorld);
  return new Matrix4().compose(evaluator.geometryPosition(entity.pivot), evaluator.rotation, evaluator.scale);
}

export function worldMatrix(entity, objects, evaluator, tracksFor, now) {
  const lineage = [];
  for (let current = entity; current; current = objects.get(current.parentId)) lineage.push(current);
  const matrix = new Matrix4();
  while (lineage.length) {
    const current = lineage.pop();
    matrix.multiply(entityMatrix(current, evaluator, tracksFor(current.id), now, matrix));
  }
  return matrix;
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

export function changeParent(entity, parentId, oldWorld, parentWorld, evaluator, tracks, now) {
  const local = oldWorld.clone().premultiply(invertFrame(parentWorld));
  const position = new Vector3().fromArray(entity.pivot ?? origin).applyMatrix4(local);
  const { rotation, scale } = orthogonalTransform(local);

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
  if (parentId) result.parentId = parentId;
  else delete result.parentId;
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
      for (const child of objects.values()) if (child.parentId === entity.id) pending.push(child);
      continue;
    }
    const matrix = matrixFor(entity);
    let local;
    if (entity.meshId) {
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
