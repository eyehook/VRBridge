import { BufferAttribute, BufferGeometry } from 'three';
import { decodeMesh } from './mesh-format.js';
import { OperationError } from './operations.js';
import { createResourceCache } from './resource-cache.js';

async function loadGeometry(id, signal) {
  try {
    const response = await fetch(`/mesh/uploads/${id}`, { signal });
    if (response.status === 404) throw new OperationError('MESH_NOT_FOUND', 'No uploaded mesh has that ID.');
    if (!response.ok) throw new Error('Mesh download failed.');
    const { positions, indices, normals, uvs, colors } = decodeMesh(new Uint8Array(await response.arrayBuffer()));
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    if (normals) geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    else geometry.computeVertexNormals();
    if (uvs) geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
    if (colors) geometry.setAttribute('color', new BufferAttribute(colors, 3));
    return geometry;
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError('MESH_LOAD_FAILED', 'The browser could not download or decode the mesh.');
  }
}

export function createMeshCache() {
  return createResourceCache(loadGeometry, geometry => geometry.dispose());
}
