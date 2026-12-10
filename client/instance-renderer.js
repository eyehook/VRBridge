import { DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { unpackInstances } from './instance-format.js';

export function allocateInstances(geometry, material, capacity) {
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.count = 0;
  return mesh;
}

export function applyInstances(entry, bytes, removed = []) {
  const { mesh, slots, ids } = entry;
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const buffer = mesh.instanceMatrix;
  function markSlot(slot) {
    const start = slot * 16;
    const last = buffer.updateRanges.at(-1);
    if (last && last.start + last.count === start) last.count += 16;
    else buffer.addUpdateRange(start, 16);
  }
  for (const id of removed) {
    const slot = slots.get(id);
    const last = ids.pop();
    if (slot !== ids.length) {
      buffer.array.copyWithin(slot * 16, ids.length * 16, (ids.length + 1) * 16);
      markSlot(slot);
      ids[slot] = last;
      slots.set(last, slot);
    }
    slots.delete(id);
  }
  if (bytes) {
    for (const [id, transform] of unpackInstances(bytes)) {
      let slot = slots.get(id);
      if (slot === undefined) {
        slot = ids.length;
        ids.push(id);
        slots.set(id, slot);
      }
      matrix.compose(position.fromArray(transform.position),
        rotation.fromArray(transform.rotation).normalize(), scale.fromArray(transform.scale));
      mesh.setMatrixAt(slot, matrix);
      markSlot(slot);
    }
  }
  mesh.count = ids.length;
  if (buffer.updateRanges.length) buffer.needsUpdate = true;
  mesh.boundingSphere = null;
  mesh.boundingBox = null;
}
