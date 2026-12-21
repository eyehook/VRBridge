import { Matrix4, OrthographicCamera, Vector3 } from 'three';

export const sizes = [64, 128, 256, 512, 1024, 2048];
export const headerBytes = 72;
export const maxShadowBytes = headerBytes + 2048 ** 2 * 2;

export function decodeShadow(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length < headerBytes ||
    view.getUint32(0) !== 0x5652534d ||
    view.getUint16(4, true) !== 1 ||
    bytes[6] !== 1 ||
    bytes[7] !== 1 ||
    view.getUint32(12, true) !== 1
  )
    throw Error('Expected VRSM v1 directional UNORM16, one face.');
  const resolution = view.getUint16(8, true);
  if (
    !sizes.includes(resolution) ||
    view.getUint16(10, true) !== resolution ||
    bytes.length !== headerBytes + 2 * resolution ** 2
  )
    throw Error('Invalid shadow dimensions or payload length.');
  const values = Array.from({ length: 7 }, (_, i) => view.getFloat64(16 + 8 * i, true));
  const center = values.slice(0, 3),
    direction = values.slice(3, 6),
    maxDistance = values[6];
  if (
    !values.every(Number.isFinite) ||
    center.some(v => Math.abs(v) > 1e7) ||
    Math.abs(Math.hypot(...direction) - 1) > 1e-8 ||
    maxDistance < 0.1 ||
    maxDistance > 1000
  )
    throw Error('Invalid shadow center, unit direction or coverage.');
  return { resolution, center, direction, maxDistance };
}

export function shadowMatrix({ center, direction, maxDistance: d }) {
  const camera = new OrthographicCamera(-d, d, d, -d, 0, 2 * d);
  const target = new Vector3(...center);
  camera.position.copy(target).addScaledVector(new Vector3(...direction), -d);
  if (direction[0] === 0 && direction[2] === 0) camera.up.set(0, 0, 1);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  return new Matrix4()
    .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
    .multiply(camera.projectionMatrix)
    .multiply(camera.matrixWorldInverse);
}

export function matchesProjection(map, center, direction) {
  return (
    map.center.every((v, i) => Math.abs(v - center[i]) < 1e-5) &&
    map.direction.every((v, i) => Math.abs(v - direction[i]) < 1e-6)
  );
}
