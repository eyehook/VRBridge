import { object, OperationError } from './operations.js';
import { tuple, worldPosition } from './api-schema.js';
import { anchor } from './position-schema.js';

const name = { type: 'string', minLength: 1, maxLength: 128 };
const unit = { type: 'number', minimum: 0, maximum: 1 };
const duration = { type: 'number', minimum: 0, maximum: 3600 };
const quaternion = tuple(4);
const vector = tuple(3, { type: 'number', minimum: -1, maximum: 1 });
const nullable = schema => ({ oneOf: [schema, { type: 'null' }] });
const list = (items, maxItems = 128) => ({ type: 'array', items, minItems: 1, maxItems });
const action = (type, fields, required) => object({ type: { enum: [type] }, target: name, ...fields }, ['type', 'target', ...required]);
const timing = { duration, hold: duration, release: duration };
const gazeTarget = { oneOf: [worldPosition, ...anchor.oneOf] };
const gazeJoint = object({ joint: name, forward: vector,
  maxAngle: { type: 'number', minimum: 0, maximum: 180 }, weight: unit }, ['joint', 'forward']);
export const modelActions = [
  action('model.setPose', { joints: list(object({ joint: name, rotation: nullable(quaternion) }, ['joint', 'rotation'])), ...timing }, ['joints']),
  action('model.setMorphs', { morphs: list(object({ mesh: name, morph: name, value: nullable(unit) }, ['mesh', 'morph', 'value'])), ...timing }, ['morphs']),
  action('model.setGaze', { lookAt: gazeTarget, joints: list(gazeJoint, 16),
    speed: { type: 'number', minimum: 1, maximum: 1080 } }, ['lookAt', 'joints']),
  action('model.clearGaze', {}, []),
  action('model.resetPose', { duration }, []),
];

const jointInfo = object({ name, rotation: quaternion }, ['name', 'rotation']);
const meshInfo = object({ mesh: name, morphs: { type: 'array', items: object({ name, value: { type: 'number' } }, ['name','value']) } }, ['mesh','morphs']);
export const inspectPoseOperation = {
  name: 'model.inspectPose', description: 'Discover a model instance’s named joints and morphs, and inspect its current visual pose and gaze tracking.',
  parameters: object({ id: name }, ['id']),
  response: object({ id: name, source: { enum: ['runtime'] }, joints: { type: 'array', items: jointInfo },
    meshes: { type: 'array', items: meshInfo }, gaze: { enum: ['inactive', 'tracking', 'unavailable'] }, lookAt: gazeTarget,
    gazeJoints: { type: 'array', items: name },
    poseOverrides: { type: 'array', items: name }, morphOverrides: { type: 'array', items: object({ mesh: name, morph: name }, ['mesh','morph']) } },
  ['id','source','joints','meshes','gaze','gazeJoints','poseOverrides','morphOverrides']),
};

export function validateModelAction(action, rig) {
  const fail = message => { throw new OperationError('INVALID_PARAMETERS', message); };
  const distinct = new Set();
  for (const row of action.joints ?? []) {
    if (distinct.has(row.joint)) fail('Use distinct joint names.');
    distinct.add(row.joint);
    if (rig && !rig.jointNames.includes(row.joint)) fail('Unknown or ambiguous model joint ' + row.joint + '.');
    if (row.rotation && Math.abs(Math.hypot(...row.rotation) - 1) > 1e-5) fail('Use a unit quaternion.');
    if (row.forward && Math.hypot(...row.forward) < 1e-9) fail('Gaze forward must be a nonzero direction.');
  }
  for (const row of action.morphs ?? []) {
    const key = JSON.stringify([row.mesh, row.morph]);
    if (distinct.has(key)) fail('Use distinct mesh and morph pairs.');
    distinct.add(key);
    if (rig && !rig.morphMeshes.some(mesh => mesh.name === row.mesh && mesh.morphs.includes(row.morph))) {
      fail('Unknown or ambiguous model morph ' + row.mesh + '/' + row.morph + '.');
    }
  }
  if (action.release !== undefined && action.hold === undefined) fail('Release requires a hold duration.');
}

// Use the imported names, after glTF name normalization. Only unambiguous
// named joints and meshes can be addressed by scene data.
export function modelRig(root) {
  const nodes = new Map();
  root.traverse(node => {
    if (!node.name || node.name.length > 128) return;
    nodes.set(node.name, nodes.has(node.name) ? null : node);
  });
  const joints = new Map(), meshes = new Map();
  for (const [name, node] of nodes) {
    if (node?.isBone) joints.set(name, node);
    if (node?.morphTargetDictionary && node.morphTargetInfluences) meshes.set(name, node);
  }
  return { joints, meshes, jointNames: [...joints.keys()], morphMeshes: [...meshes].map(([name, node]) => ({
    name, morphs: Object.keys(node.morphTargetDictionary).filter(name => name.length && name.length <= 128),
  })) };
}
