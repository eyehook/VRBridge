// Little-endian uint32 ID followed by position, quaternion and scale as Float32.
export const instanceBytes = 44;
export const maxInstanceCount = 1000000;

export function packInstances(instances) {
  const bytes = new Uint8Array(instances.size * instanceBytes);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [id, { position, rotation, scale }] of instances) {
    view.setUint32(offset, id, true);
    offset += 4;
    for (const vector of [position, rotation, scale]) {
      for (const value of vector) {
        view.setFloat32(offset, value, true);
        offset += 4;
      }
    }
  }
  return bytes;
}

export const transformBytes = instanceBytes - 4;

function readTransform(view, offset) {
  const vector = (start, length) => Array.from({ length }, (_, index) =>
    view.getFloat32(offset + start + index * 4, true));
  return { position: vector(0, 3), rotation: vector(12, 4), scale: vector(28, 3) };
}

export function* unpackInstances(bytes) {
  if (bytes.byteLength % instanceBytes || bytes.byteLength > maxInstanceCount * instanceBytes) {
    throw new Error('Invalid instance data length.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset < bytes.byteLength; offset += instanceBytes) {
    yield [view.getUint32(offset, true), readTransform(view, offset + 4)];
  }
}

export function* unpackTransforms(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset < bytes.byteLength; offset += transformBytes) {
    yield readTransform(view, offset);
  }
}
