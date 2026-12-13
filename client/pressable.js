import { Matrix4, Vector3 } from 'three';
import { createSpatialTest, volumeOutline } from './detection.js';
import { handPill } from './hand-markers.js';
import { OperationError } from './operations.js';

const hands = ['leftController', 'rightController'];
const capsuleTarget = { capsule: { type: 'capsule', ...handPill } };
const up = new Vector3(0, 1, 0);
const right = new Vector3(1, 0, 0);
const zero = [0, 0, 0];
const epsilon = 1e-7;

export function createPressableRuntime(scene, references) {
  let states = new Map();
  let byTarget = new Map();
  const overlap = createSpatialTest();
  const restingBox = new Matrix4();
  const inverse = new Matrix4();
  const normal = new Vector3();
  const tip = new Vector3();
  const stroke = new Vector3();
  const offset = new Vector3();
  const inverseParent = new Matrix4();

  function clearContact(state, reason) {
    if (state.contact) {
      state.events.add('cancel');
      state.lastCancellation = reason;
    }
    state.contact = false;
    state.activated = false;
    for (const hand of state.hands) {
      hand.sampled = false;
      hand.contact = false;
    }
  }

  function sync(rows = [], reset = false) {
    const next = new Map();
    for (const { id, definition } of rows) {
      const previous = reset ? undefined : states.get(id);
      const signature = JSON.stringify(definition);
      if (signature === previous?.signature) {
        next.set(id, previous);
        continue;
      }
      const axis = new Vector3().fromArray(definition.axis).normalize();
      const x = new Vector3().crossVectors(Math.abs(axis.y) < 0.99 ? up : right, axis).normalize();
      const y = new Vector3().crossVectors(axis, x);
      const outline = definition.debug ? volumeOutline(definition.shape) : null;
      if (outline) scene.add(outline);
      const sameTarget = previous?.definition.target === definition.target;
      const state = {
        id, definition, signature, outline, enabled: definition.enabled ?? true,
        box: new Matrix4().makeBasis(x, y, axis).setPosition(new Vector3().fromArray(definition.offset ?? zero)),
        contact: previous?.contact ?? false,
        activated: false,
        depression: sameTarget ? Math.min(previous.depression, definition.travel) : 0,
        lastCancellation: previous?.lastCancellation ?? null,
        events: new Set(previous?.events),
        localOffset: new Vector3(),
        hands: hands.map(() => ({ sampled: false, contact: false, tip: new Vector3() })),
      };
      clearContact(state, state.enabled ? 'edited' : 'disabled');
      next.set(id, state);
    }
    for (const [id, state] of states) {
      if (!state.outline || next.get(id) === state) continue;
      state.outline.removeFromParent();
      state.outline.geometry.dispose();
      state.outline.material.dispose();
    }
    byTarget = new Map([...next.values()].map(state => [state.definition.target, state]));
    states = next;
  }

  function sample(state, dt, suspension) {
    const { shape, travel, threshold, returnSpeed } = state.definition;
    if (suspension || !state.enabled) {
      if (suspension) clearContact(state, suspension);
      state.depression = Math.max(0, state.depression - returnSpeed * dt);
      return;
    }

    inverse.copy(restingBox).invert();
    const e = inverse.elements;
    // The inverse row gives the face normal even when ancestor scale skews the box.
    normal.set(e[2], e[6], e[10]).normalize();
    const halfWidth = shape.dimensions[0] / 2;
    const halfHeight = shape.dimensions[1] / 2;
    const front = -shape.dimensions[2] / 2;
    const worldDepthPerUnit = stroke.length();
    let contact = false;
    let lostContact = false;
    let depth = 0;
    for (let i = 0; i < hands.length; i++) {
      const hand = state.hands[i];
      const frame = references.get(hands[i]);
      if (frame?.status !== 'current' || frame.emulated) {
        lostContact ||= hand.contact;
        hand.contact = hand.sampled = false;
        continue;
      }
      const m = frame.matrix.elements;
      const end = Math.sign(normal.x * m[8] + normal.y * m[9] + normal.z * m[10]) * handPill.segmentLength / 2;
      tip.set(m[12] + m[8] * end, m[13] + m[9] * end, m[14] + m[10] * end)
        .addScaledVector(normal, handPill.radius).applyMatrix4(inverse);
      if (!hand.contact && hand.sampled && hand.tip.z < front && tip.z >= front) {
        const fraction = (front - hand.tip.z) / (tip.z - hand.tip.z);
        const x = hand.tip.x + (tip.x - hand.tip.x) * fraction;
        const y = hand.tip.y + (tip.y - hand.tip.y) * fraction;
        hand.contact = Math.abs(x) <= halfWidth && Math.abs(y) <= halfHeight;
      }
      hand.tip.copy(tip);
      hand.sampled = true;
      if (!hand.contact) continue;
      const onFront = Math.abs(tip.z - front) <= epsilon &&
        Math.abs(tip.x) <= halfWidth && Math.abs(tip.y) <= halfHeight;
      hand.contact = onFront ||
        (tip.z >= front && overlap(shape, restingBox, frame.matrix, capsuleTarget) === true);
      if (!hand.contact) continue;
      contact = true;
      depth = Math.max(depth, (tip.z - front) * worldDepthPerUnit);
    }

    if (contact && !state.contact) {
      state.timing = { contactMs: performance.now(), activationMs: null };
      state.events.add('contact');
    }
    if (!contact && state.contact) {
      if (lostContact) {
        clearContact(state, 'trackingLost');
      } else {
        state.events.add('release');
        state.activated = false;
      }
    }
    state.contact = contact;
    state.depression = contact ? Math.min(travel, depth) : Math.max(0, state.depression - returnSpeed * dt);
    if (contact && !state.activated && state.depression + epsilon >= threshold) {
      state.activated = true;
      state.timing.activationMs = performance.now();
      state.events.add('press');
    }
  }

  function apply(state, mesh, pivot, current, frame) {
    state.localOffset.set(0, 0, 0);
    if (!state.enabled && !state.depression && !state.outline) return;
    mesh.updateWorldMatrix(true, false);
    restingBox.copy(mesh.matrixWorld);
    offset.fromArray(pivot ?? zero).applyMatrix4(restingBox);
    restingBox.setPosition(offset).multiply(state.box);
    stroke.setFromMatrixColumn(restingBox, 2);
    if (state.outline) {
      state.outline.visible = current && state.enabled;
      state.outline.matrix.copy(restingBox);
      state.outline.matrixWorldNeedsUpdate = true;
    }
    if (frame) sample(state, frame.dt, frame.suspension ?? (current && stroke.lengthSq() ? null : 'trackingLost'));
    if (!state.depression || !stroke.lengthSq()) return;

    // Convert the world-meter stroke vector into the mesh's parent space.
    offset.copy(stroke).normalize().multiplyScalar(state.depression);
    if (mesh.parent) {
      inverseParent.copy(mesh.parent.matrixWorld).invert();
      offset.applyMatrix4(inverseParent);
      offset.sub(stroke.setFromMatrixPosition(inverseParent));
    }
    state.localOffset.copy(offset);
    mesh.position.add(offset);
  }

  return {
    sync, apply,
    byId: id => states.get(id),
    get: target => byTarget.get(target),
    targets: () => byTarget.keys(),
    hasEvent: (id, event) => states.get(id)?.events.has(event),
    offsets() {
      return [...byTarget].filter(([, state]) => state.localOffset.lengthSq() > 0)
        .map(([id, state]) => ({ id, offset: state.localOffset.toArray() }));
    },
    finishFrame() {
      for (const state of states.values()) state.events.clear();
    },
    inspect(id) {
      const state = states.get(id);
      if (!state) throw new OperationError('OBJECT_NOT_FOUND', `No pressable has ID ${id} in the viewer.`);
      const { enabled, contact, activated, depression, lastCancellation } = state;
      return { id, enabled, contact, activated, depression, lastCancellation, ...(state.timing && { timing: state.timing }) };
    },
  };
}
