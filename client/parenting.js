import { Matrix4, Quaternion, Vector3 } from 'three';

export const parentReferences = ['player', 'headset', 'leftController', 'rightController'];
export const inheritanceModes = ['full', 'none', 'yaw'];

export function createParentFrame() {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const forward = new Vector3();
  const pivotOffset = new Vector3();
  const up = new Vector3(0, 1, 0);
  return function effectiveFrame(matrix, mode, heading, target = new Matrix4(), pivot, sampledYaw) {
    if (mode === 'full') return target.copy(matrix);
    matrix.decompose(position, rotation, scale);
    if (pivot) position.add(pivotOffset.fromArray(pivot).multiply(scale).applyQuaternion(rotation));
    if (mode === 'yaw') {
      if (sampledYaw === undefined) {
        forward.set(0, 0, -1).applyQuaternion(rotation);
        const horizontal = Math.hypot(forward.x, forward.z);
        heading.usable = horizontal >= (heading.usable ? 0.05 : 0.1);
        if (heading.usable) heading.angle = Math.atan2(-forward.x, -forward.z);
      }
      rotation.setFromAxisAngle(up, sampledYaw ?? heading.angle ?? 0);
    } else rotation.identity();
    if (pivot) position.sub(pivotOffset.fromArray(pivot).multiply(scale).applyQuaternion(rotation));
    return target.compose(position, rotation, scale);
  };
}
