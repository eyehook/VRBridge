import { OperationError } from '../client/operations.js';

export const defaults = { color: '#ffffff', roughness: 0.5, metalness: 0, opacity: 1 };

export function resolveMaterial(base, patch) {
  const result = { ...base, ...patch };
  result.color = result.color.toLowerCase();
  if (result.emissive !== undefined) result.emissive = result.emissive.toLowerCase();
  if (result.textureId === null) delete result.textureId;
  return result;
}

export function bindMaterial(data, changes, materials) {
  if (changes.materialId === null) {
    delete data.materialId;
    delete data.overrides;
  } else if (data.materialId) {
    const shared = materials.get(data.materialId);
    if (!shared) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown material ID.');
    data.overrides = { ...(changes.materialId ? {} : data.overrides), ...changes.material };
    data.material = resolveMaterial(shared.material, data.overrides);
  }
  return data;
}

// Only the reference and overrides belong on disk. Rendering and GLB use
// resolved values, including on a fresh load.
export function storedObject(object) {
  if (!object.materialId) return object;
  const { material, ...stored } = object;
  return stored;
}
