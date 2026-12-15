export const meshLimits = { maxVertices: 65_536, maxTriangles: 100_000, maxCoordinate: 1000 };
const headerBytes = 16;
export const maxMeshBytes = headerBytes + meshLimits.maxVertices * 44 + meshLimits.maxTriangles * 12;

export class MeshFormatError extends Error {}

export function decodeMesh(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < headerBytes || view.getUint32(0) !== 0x5652424d) {
    throw new MeshFormatError('Expected a VRBM mesh header.');
  }
  const version = view.getUint16(4, true);
  const flags = view.getUint16(6, true);
  const vertexCount = view.getUint32(8, true);
  const triangleCount = view.getUint32(12, true);
  const hasNormals = Boolean(flags & 1);
  const hasUvs = Boolean(flags & 2);
  const hasColors = Boolean(flags & 4);
  if (version !== 1 || (flags & ~7)) throw new MeshFormatError('Unsupported mesh version or flags.');
  if (vertexCount < 3 || vertexCount > meshLimits.maxVertices ||
      triangleCount < 1 || triangleCount > meshLimits.maxTriangles) {
    throw new MeshFormatError('Mesh vertex or triangle count is outside the supported limits.');
  }
  const stride = 12 + (hasNormals ? 12 : 0) + (hasUvs ? 8 : 0) + (hasColors ? 12 : 0);
  if (view.byteLength !== headerBytes + stride * vertexCount + 12 * triangleCount) {
    throw new MeshFormatError('Mesh byte length does not match its header.');
  }

  let offset = headerBytes;
  function floats(count, attribute, maximum = Infinity, minimum = -maximum) {
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++, offset += 4) {
      const value = view.getFloat32(offset, true);
      if (!Number.isFinite(value) || value < minimum || value > maximum) {
        throw new MeshFormatError(`Mesh ${attribute} contain an out-of-range value.`);
      }
      values[i] = value;
    }
    return values;
  }

  const positions = floats(vertexCount * 3, 'positions', meshLimits.maxCoordinate);
  const normals = hasNormals ? floats(vertexCount * 3, 'normals', 1) : null;
  const uvs = hasUvs ? floats(vertexCount * 2, 'UVs') : null;
  const colors = hasColors ? floats(vertexCount * 3, 'colors', 1, 0) : null;
  const indices = new Uint32Array(triangleCount * 3);
  for (let i = 0; i < indices.length; i++, offset += 4) {
    const index = view.getUint32(offset, true);
    if (index >= vertexCount) throw new MeshFormatError('Mesh index refers to a missing vertex.');
    indices[i] = index;
  }
  return { vertexCount, triangleCount, positions, normals, uvs, colors, indices };
}

export function encodeMesh({ positions, indices, normals, uvs, colors }) {
  const vertexCount = positions.length / 3;
  const triangleCount = indices.length / 3;
  if (!Number.isInteger(vertexCount) || vertexCount < 3 || vertexCount > meshLimits.maxVertices ||
      !Number.isInteger(triangleCount) || triangleCount < 1 || triangleCount > meshLimits.maxTriangles ||
      (normals && normals.length !== vertexCount * 3) || (uvs && uvs.length !== vertexCount * 2) ||
      (colors && colors.length !== vertexCount * 3)) {
    throw new MeshFormatError('Mesh attributes or counts are outside the supported limits.');
  }
  const attributes = [positions, normals, uvs, colors].filter(Boolean);
  const bytes = new Uint8Array(headerBytes + (attributes.reduce((sum, values) => sum + values.length, 0) + indices.length) * 4);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x5652424d);
  view.setUint16(4, 1, true);
  view.setUint16(6, (normals ? 1 : 0) | (uvs ? 2 : 0) | (colors ? 4 : 0), true);
  view.setUint32(8, vertexCount, true);
  view.setUint32(12, triangleCount, true);
  let offset = headerBytes;
  for (const values of attributes) {
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  }
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
      throw new MeshFormatError('Mesh index refers to a missing vertex.');
    }
    view.setUint32(offset, index, true);
    offset += 4;
  }
  return bytes;
}
