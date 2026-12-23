import { Quaternion, Vector3, Matrix4 } from 'three';
import { modelRig, validateModelAction } from './model-control-schema.js';

const radians = Math.PI / 180;
const identity = new Quaternion();
const fraction = (elapsed, duration) => duration ? Math.max(0, Math.min(1, elapsed / duration)) : 1;

export function createModelControl(root) {
  const rig = modelRig(root);
  const poses = new Map(), morphs = new Map(), gaze = new Map();
  const baseRotations = new Map(), baseMorphs = new Map();
  let lookAt, tracking = 'inactive', previousTime;
  let gazeSpeed = 180;
  const target = new Vector3(), direction = new Vector3(), forward = new Vector3();
  const inverse = new Matrix4(), desired = new Quaternion();

  function restore() {
    for (const [node, rotation] of baseRotations) node.quaternion.copy(rotation);
    for (const [node, values] of baseMorphs) node.morphTargetInfluences.splice(0, values.length, ...values);
    baseRotations.clear();
    baseMorphs.clear();
  }

  function remember(node) {
    if (!baseRotations.has(node)) baseRotations.set(node, node.quaternion.clone());
  }

  function blend(row, now) {
    const elapsed = Math.max(0, (now - row.start) / 1000);
    const t = fraction(elapsed, row.duration);
    let weight = row.fromWeight + (row.toWeight - row.fromWeight) * t;
    if (row.hold !== undefined && elapsed >= row.duration + row.hold) {
      weight *= 1 - fraction(elapsed - row.duration - row.hold, row.release);
    }
    const value = row.from instanceof Quaternion ? row.from.clone().slerp(row.to, t) : row.from + (row.to - row.from) * t;
    return { value, weight, done: t === 1 && weight === 0 };
  }

  function change(map, key, value, action, now, fields = {}) {
    const previous = map.get(key);
    if (!previous && value === null) return;
    const current = previous ? blend(previous, now) : { value, weight: 0 };
    map.set(key, { ...fields, from: current.value, to: value ?? current.value, fromWeight: current.weight,
      toWeight: value === null ? 0 : 1, start: now, duration: action.duration ?? .2,
      hold: value === null ? undefined : action.hold, release: action.release ?? .2 });
  }

  function execute(action, now) {
    validateModelAction(action, rig);
    switch (action.type) {
      case 'model.setPose':
        for (const {joint, rotation} of action.joints) {
          change(poses, joint, rotation && new Quaternion().fromArray(rotation).normalize(), action, now);
        }
        break;
      case 'model.setMorphs':
        for (const {mesh, morph, value} of action.morphs) {
          change(morphs, JSON.stringify([mesh,morph]), value, action, now, { mesh, morph });
        }
        break;
      case 'model.setGaze':
        lookAt = action.lookAt;
        gazeSpeed = action.speed ?? 180;
        for (const row of gaze.values()) row.enabled = false;
        for (const spec of action.joints) {
          const current = gaze.get(spec.joint)?.offset ?? new Quaternion();
          gaze.set(spec.joint, { ...spec, enabled: true, offset: current });
        }
        break;
      case 'model.clearGaze':
        lookAt = undefined;
        for (const row of gaze.values()) row.enabled = false;
        break;
      case 'model.resetPose':
        for (const joint of poses.keys()) change(poses, joint, null, action, now);
        for (const [key, {mesh, morph}] of morphs) change(morphs, key, null, action, now, {mesh,morph});
        lookAt = undefined;
        for (const row of gaze.values()) row.enabled = false;
        break;
    }
  }

  function apply(now, resolve) {
    restore();
    for (const [joint, row] of poses) {
      const {value, weight, done} = blend(row, now);
      if (done) { poses.delete(joint); continue; }
      const node = rig.joints.get(joint);
      remember(node);
      node.quaternion.multiply(desired.copy(identity).slerp(value, weight));
    }
    for (const [key, row] of morphs) {
      const {value, weight, done} = blend(row, now);
      if (done) { morphs.delete(key); continue; }
      const node = rig.meshes.get(row.mesh);
      const index = node.morphTargetDictionary[row.morph];
      if (!baseMorphs.has(node)) baseMorphs.set(node, node.morphTargetInfluences.slice());
      node.morphTargetInfluences[index] += (value - node.morphTargetInfluences[index]) * weight;
    }
    const dt = Math.min(.1, Math.max(0, (now - (previousTime ?? now)) / 1000));
    previousTime = now;
    const matrix = lookAt && !Array.isArray(lookAt) && resolve(lookAt);
    const available = Array.isArray(lookAt) || Boolean(matrix);
    tracking = lookAt ? (available ? 'tracking' : 'unavailable') : 'inactive';
    if (available) {
      if (Array.isArray(lookAt)) target.fromArray(lookAt);
      else target.setFromMatrixPosition(matrix);
    }
    // Visit ancestors before descendants, so targets are solved in the updated
    // frame of the neck/head when eyes are also controlled.
    if (gaze.size) for (const node of rig.joints.values()) {
      const row = gaze.get(node.name);
      if (!row) continue;
      desired.identity();
      if (row.enabled && available) {
        node.updateWorldMatrix(true, false);
        direction.copy(target).applyMatrix4(inverse.copy(node.matrixWorld).invert());
        if (direction.lengthSq() > 1e-12) {
          forward.fromArray(row.forward).normalize();
          desired.setFromUnitVectors(forward, direction.normalize());
          const angle = desired.angleTo(identity);
          const limit = (row.maxAngle ?? 60) * radians;
          if (angle > limit) desired.slerp(identity, 1 - limit / angle);
          desired.slerp(identity, 1 - (row.weight ?? 1));
        }
      }
      row.offset.rotateTowards(desired, gazeSpeed * radians * dt);
      if (!row.enabled && row.offset.angleTo(identity) < 1e-5) { gaze.delete(node.name); continue; }
      remember(node);
      node.quaternion.multiply(row.offset);
    }
    return poses.size + morphs.size + gaze.size > 0;
  }

  return { restore, execute, apply,
    reset() { restore(); poses.clear(); morphs.clear(); gaze.clear(); lookAt = undefined; tracking = 'inactive'; previousTime = undefined; },
    inspect(id) {
      return { id, source: 'runtime', gaze: tracking, ...(lookAt && { lookAt }),
        gazeJoints: [...gaze].filter(([,row]) => row.enabled).map(([joint]) => joint),
        joints: [...rig.joints].map(([name, node]) => ({ name, rotation: node.quaternion.toArray() })),
        meshes: rig.morphMeshes.map(({name, morphs}) => ({mesh: name, morphs: morphs.map(morph => ({
          name: morph, value: rig.meshes.get(name).morphTargetInfluences[rig.meshes.get(name).morphTargetDictionary[morph]],
        }))})),
        poseOverrides: [...poses.keys()], morphOverrides: [...morphs.values()].map(({mesh,morph}) => ({mesh,morph})),
      };
    },
  };
}
