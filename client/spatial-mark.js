import {
  BoxGeometry, BufferAttribute, BufferGeometry, EdgesGeometry, Line, LineBasicMaterial,
  LineSegments, Vector3,
} from 'three';
import { object } from './operations.js';
import { tuple } from './scene.js';

const NORMAL = 'NORMAL';
const MARK_HORIZONTAL = 'MARK_HORIZONTAL';
const MARK_VERTICAL = 'MARK_VERTICAL';
const markerSize = 0.10;
const gridSpacing = 0.25;
const minGroundSlope = 0.001;
const minHorizontalLengthSquared = 0.0001;
const idleRayLength = 2;

const snap = value => Math.round(value / gridSpacing) * gridSpacing;
const finite = vector => Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);

function createLine(color) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(6), 3));
  const line = new Line(geometry, new LineBasicMaterial({ color }));
  line.frustumCulled = false;
  line.visible = false;
  return line;
}

function setLine(line, x1, y1, z1, x2, y2, z2) {
  const vertices = line.geometry.attributes.position;
  vertices.setXYZ(0, x1, y1, z1);
  vertices.setXYZ(1, x2, y2, z2);
  vertices.needsUpdate = true;
}

export function createSpatialMark(registry, scene, rig) {
  const box = new BoxGeometry(markerSize, markerSize, markerSize);
  const marker = new LineSegments(new EdgesGeometry(box), new LineBasicMaterial({ color: 0xff0000 }));
  box.dispose();
  marker.visible = false;
  const ray = createLine(0x334155);
  const guide = createLine(0x64748b);
  scene.add(marker, ray, guide);

  const origin = new Vector3();
  const direction = new Vector3();
  const endpoint = new Vector3();
  const candidate = new Vector3();
  const preview = new Vector3();
  let mode = NORMAL;
  let confirmed = null;
  let lockedX = 0;
  let lockedZ = 0;
  let valid = false;
  let aHeld = false;
  let triggerHeld = false;

  function readPosition() {
    return confirmed?.toArray() ?? null;
  }

  registry.register('player.getMarkedPosition', 'Read the confirmed world-space mark in meters.',
    object(), { oneOf: [
      object({ available: { enum: [true] }, position: tuple(3) }, ['available', 'position']),
      object({ available: { enum: [false] }, position: { type: 'null' } }, ['available', 'position']),
    ] }, () => ({ available: confirmed !== null, position: readPosition() }));

  function finish() {
    mode = NORMAL;
    valid = false;
    marker.visible = confirmed !== null;
    if (confirmed) {
      marker.position.copy(confirmed);
      marker.material.color.setHex(0x008000);
    }
    ray.visible = false;
    guide.visible = false;
  }

  function update(frame, reference, input, suspended = false) {
    const buttons = input?.gamepad.buttons;
    const aPressed = buttons?.[4]?.pressed ?? true;
    const triggerPressed = buttons?.[0]?.pressed ?? true;
    const enterOrCancel = aPressed && !aHeld && !!buttons?.[4];
    const advance = triggerPressed && !triggerHeld && !!buttons?.[0];
    aHeld = aPressed;
    triggerHeld = triggerPressed;
    valid = false;

    if (!suspended && enterOrCancel) {
      if (mode !== NORMAL) {
        finish();
        return;
      }
      mode = MARK_HORIZONTAL;
      marker.visible = false;
      marker.material.color.setHex(0xff0000);
    }
    if (mode === NORMAL) return;

    ray.visible = false;
    if (suspended || !reference || !input || input.targetRayMode !== 'tracked-pointer') return;
    const pose = frame.getPose(input.targetRaySpace, reference);
    if (!pose || pose.emulatedPosition) return;

    // Transform the target ray into the same world used by locomotion and scene objects.
    origin.copy(pose.transform.position).applyMatrix4(rig.matrixWorld);
    direction.set(0, 0, -1).applyQuaternion(pose.transform.orientation).transformDirection(rig.matrixWorld);
    if (!finite(origin) || !finite(direction)) return;

    const snapping = buttons[1]?.pressed === true;
    endpoint.copy(origin).addScaledVector(direction, idleRayLength);
    if (mode === MARK_HORIZONTAL) {
      const distance = -origin.y / direction.y;
      if (Math.abs(direction.y) >= minGroundSlope && distance > 0 && Number.isFinite(distance)) {
        candidate.copy(origin).addScaledVector(direction, distance);
        candidate.set(snapping ? snap(candidate.x) : candidate.x, 0, snapping ? snap(candidate.z) : candidate.z);
        valid = finite(candidate);
        if (valid) endpoint.copy(candidate);
      }
      marker.visible = valid;
    } else {
      // Project onto the horizontal plane to find the ray parameter nearest the vertical line.
      const horizontalLengthSquared = direction.x ** 2 + direction.z ** 2;
      const distance = ((lockedX - origin.x) * direction.x + (lockedZ - origin.z) * direction.z) /
        horizontalLengthSquared;
      if (horizontalLengthSquared >= minHorizontalLengthSquared && distance >= 0 && Number.isFinite(distance)) {
        const height = origin.y + distance * direction.y;
        candidate.set(lockedX, snapping ? snap(height) : height, lockedZ);
        valid = finite(candidate);
        if (valid) endpoint.copy(origin).addScaledVector(direction, distance);
      }
    }
    if (valid) {
      preview.copy(candidate);
      marker.position.copy(preview);
    }
    if (advance && valid) {
      if (mode === MARK_VERTICAL) {
        confirmed = preview.clone();
        finish();
        return;
      }
      lockedX = preview.x;
      lockedZ = preview.z;
      mode = MARK_VERTICAL;
    }

    setLine(ray, origin.x, origin.y, origin.z, endpoint.x, endpoint.y, endpoint.z);
    ray.visible = true;
    if (mode === MARK_VERTICAL) {
      setLine(guide, lockedX, 0, lockedZ, lockedX, preview.y, lockedZ);
      guide.visible = true;
    }
  }

  return { readPosition, update, endSession: finish };
}
