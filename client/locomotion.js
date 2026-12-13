import { Quaternion, Vector3 } from 'three';

const up = new Vector3(0, 1, 0);
const deadZone = 0.18;
const walkingSpeed = 5;
const turnSpeed = Math.PI / 2;

function stick(x, y = 0) {
  const magnitude = Math.hypot(x, y);
  return magnitude > deadZone ? (Math.min(1, magnitude) - deadZone) / ((1 - deadZone) * magnitude) : 0;
}

export const hasWalkingInput = (x, y) => Math.hypot(x, y) > deadZone;

export function createLocomotion(rig) {
  const pivot = new Vector3();
  const rotated = new Vector3();
  const forward = new Vector3();
  const right = new Vector3();
  const headRotation = new Quaternion();
  const turn = new Quaternion();

  return function move(head, x, y, turnAxis, dt) {
    const turnAngle = -turnAxis * stick(turnAxis) * turnSpeed * dt;
    if (turnAngle !== 0) {
      turn.setFromAxisAngle(up, turnAngle);
      // Rotate around the physical headset, including its room-scale offset.
      pivot.copy(head.position).applyQuaternion(rig.quaternion);
      rotated.copy(pivot).applyQuaternion(turn);
      rig.position.add(pivot).sub(rotated);
      rig.quaternion.premultiply(turn).normalize();
    }
    const speed = stick(x, y) * walkingSpeed * dt;
    if (speed !== 0) {
      headRotation.copy(head.orientation).premultiply(rig.quaternion);
      forward.set(0, 0, -1).applyQuaternion(headRotation);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1).applyQuaternion(rig.quaternion);
      forward.normalize();
      right.crossVectors(forward, up);
      rig.position.addScaledVector(forward, -y * speed).addScaledVector(right, x * speed);
    }
    if (turnAngle !== 0 || speed !== 0) rig.updateMatrixWorld(true);
  };
}
