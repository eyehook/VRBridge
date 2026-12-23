import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimationClip, Bone, Group, Matrix4, Mesh, Quaternion, Vector3, VectorKeyframeTrack } from 'three';
import { createModelControl } from '../client/model-control.js';
import { instantiateModel } from '../client/model.js';
import { visitBehavior } from '../client/behavior-links.js';
import { actionSchema } from '../client/behavior-schema.js';
import { invalid } from '../client/operations.js';

const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, `${a} != ${b}`);
const turn = new Quaternion().setFromAxisAngle(new Vector3(0,1,0), Math.PI/2);
function fixture() {
  const root = new Group();
  const head = new Bone(); head.name = 'Head'; root.add(head);
  const eye = new Bone(); eye.name = 'Eye'; head.add(eye);
  const face = new Mesh(); face.name = 'Face'; root.add(face);
  face.morphTargetDictionary = { Blink: 0, Smile: 1 };
  face.morphTargetInfluences = [.25, .5];
  return { root, head, eye, face, control: createModelControl(root) };
}

test('joint and morph overrides blend with animated base, release independently, and restore on reset', () => {
  const {head, face, control} = fixture();
  const execute = (action, now = 0) => control.execute({ target:'actor', ...action }, now);
  execute({ type:'model.setPose', duration:1, hold:1, release:1,
    joints:[{joint:'Head', rotation:turn.toArray()}] });
  execute({ type:'model.setMorphs', duration:1, morphs:[{mesh:'Face', morph:'Blink', value:1}] });
  control.apply(500, () => null);
  close(head.quaternion.angleTo(new Quaternion()), Math.PI/4);
  close(face.morphTargetInfluences[0], .625);
  control.restore();
  // Simulate the next frame's underlying animation.
  head.quaternion.setFromAxisAngle(new Vector3(0,0,1), .2);
  const base = head.quaternion.clone();
  face.morphTargetInfluences[0] = .4;
  control.apply(1000, () => null);
  close(head.quaternion.angleTo(base.clone().multiply(turn)), 0);
  close(face.morphTargetInfluences[0], 1);
  control.apply(2500, () => null);
  close(head.quaternion.angleTo(base), Math.PI/4);
  control.apply(3000, () => null);
  close(head.quaternion.angleTo(base), 0);
  assert.deepEqual(control.inspect('actor').poseOverrides, []);
  execute({ type:'model.setMorphs', duration:0, morphs:[{mesh:'Face', morph:'Blink', value:null}] }, 3000);
  assert.equal(control.apply(3000, () => null), false);
  close(face.morphTargetInfluences[0], .4);
  close(face.morphTargetInfluences[1], .5);
  control.reset();
  close(head.quaternion.angleTo(base), 0);
});

test('gaze follows live anchors with bounded angles, recovers from tracking loss, and clears smoothly', () => {
  const {root, head, eye, control} = fixture();
  root.position.set(2,0,0);
  root.rotation.y = Math.PI/2;
  const action = { type:'model.setGaze', target:'actor', lookAt:{ref:'headset'}, speed:360,
    joints:[{joint:'Eye', forward:[0,0,1], maxAngle:30}, {joint:'Head', forward:[0,0,1], maxAngle:45}] };
  assert.equal(invalid(action, actionSchema), null);
  control.execute(action, 0);
  let frame = new Matrix4().makeTranslation(2,0,-2);
  const tick = time => control.apply(time, () => frame);
  tick(0); tick(100); tick(200);
  close(head.quaternion.angleTo(new Quaternion()), Math.PI/4);
  close(eye.quaternion.angleTo(new Quaternion()), Math.PI/6);
  assert.equal(control.inspect('actor').gaze, 'tracking');
  frame = null;
  tick(300); tick(400);
  close(head.quaternion.angleTo(new Quaternion()), 0);
  close(eye.quaternion.angleTo(new Quaternion()), 0);
  assert.equal(control.inspect('actor').gaze, 'unavailable');
  frame = new Matrix4().makeTranslation(4,0,0);
  tick(500);
  close(head.quaternion.angleTo(new Quaternion()), 0);
  control.execute({type:'model.clearGaze', target:'actor'}, 500);
  assert.equal(tick(600), false);
  assert.equal(control.inspect('actor').gaze, 'inactive');
});

test('invalid names or quaternions reject a complete pose request before changing it; gaze anchors are linked', () => {
  const {control} = fixture();
  assert.throws(() => control.execute({type:'model.setPose', joints:[{joint:'Head', rotation:turn.toArray()},
    {joint:'missing',rotation:[0,0,0,1]}]}, 0), /Unknown or ambiguous/);
  assert.throws(() => control.execute({type:'model.setPose', joints:[{joint:'Head', rotation:[0,0,0,0]}]}, 0), /unit quaternion/);
  assert.deepEqual(control.inspect('actor').poseOverrides, []);
  assert.throws(() => control.execute({type:'model.setMorphs', morphs:[{mesh:'Face',morph:'missing',value:1}]}, 0), /Unknown or ambiguous/);
  const references = [];
  visitBehavior('trigger', {source:{type:'manual'}, actions:[{type:'model.setGaze',target:'actor',lookAt:{ref:'entity',id:'look'},joints:[{joint:'Head',forward:[0,0,1]}]}]},
    (kind, object, key) => references.push([kind, object[key]]));
  assert.deepEqual(references, [['entity','look'],['entity','actor']]);
});


test('distance-driven model gait blends matching channels and keeps independent idle animation playing', () => {
  const root = new Group();
  for (const name of ['Leg','Eye']) { const bone = new Bone(); bone.name = name; root.add(bone); }
  const idle = new AnimationClip('Idle',1,[
    new VectorKeyframeTrack('Leg.position',[0,1],[0,0,0,1,0,0]),
    new VectorKeyframeTrack('Eye.position',[0,1],[0,0,0,0,1,0]),
  ]);
  const walk = new AnimationClip('Walk',1,[new VectorKeyframeTrack('Leg.position',[0,1],[0,0,0,2,0,0])]);
  const parent = new Group();
  const instance = instantiateModel({scene:root, animations:[idle,walk]},parent,{release(){}});
  const gait = {definition:{idle:'Idle',walk:'Walk',metersPerCycle:1},phase:0,walkWeight:0};
  const tracks = [];
  instance.evaluate(tracks,0,undefined,gait);
  gait.phase=.25; gait.walkWeight=.5;
  instance.evaluate(tracks,750,undefined,gait);
  close(parent.getObjectByName('Leg').position.x,.625);
  close(parent.getObjectByName('Eye').position.y,.75);
  gait.walkWeight=1;
  instance.evaluate(tracks,800,undefined,gait);
  close(parent.getObjectByName('Leg').position.x,.5);
  close(parent.getObjectByName('Eye').position.y,.8);
  gait.walkWeight=0;
  instance.evaluate(tracks,900,undefined,gait);
  close(parent.getObjectByName('Leg').position.x,.9);
  close(parent.getObjectByName('Eye').position.y,.9);
  instance.dispose();
});
