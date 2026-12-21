import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { playbackAt } from '../client/animation.js';
import { compilePath, createPathEvaluator } from '../client/path-animation.js';
import { restoreAnimations, saveAnimations } from '../server/animation.js';

const linear = { interpolation: 'linear', closed: false, points: [[0, 0, 0], [0, 0, -10]] };
const forward = new Vector3(0, 0, -1);

function sample(track) {
  const evaluate = createPathEvaluator();
  return (time, direction = 1) => {
    const position = new Vector3();
    const rotation = new Quaternion();
    evaluate(track, { time, direction }, position, rotation);
    return { position, rotation };
  };
}

test('closed Catmull-Rom maintains physical speed and heading across its seam', () => {
  const track = {
    path: { interpolation: 'catmull-rom', closed: true,
      points: [[0, 0, 0], [0.5, 0, -1], [2, 0, -9], [6, 4, -8], [8, 6, 0]] },
    motion: { mode: 'constant-speed', speed: 2 }, orientation: { mode: 'tangent' },
  };
  const pose = sample(track);
  const { duration } = compilePath(track);
  const first = pose(0);
  const last = pose(duration);
  assert.ok(first.position.distanceTo(last.position) < 1e-8);
  assert.ok(first.rotation.angleTo(last.rotation) < 1e-6);
  for (let i = 0; i < 1500; i++) {
    const step = duration / 1500;
    const displacement = pose(i * step).position.distanceTo(pose((i + 1) * step).position);
    assert.ok(Math.abs(displacement / step - 2) < 0.04, `speed at sample ${i}: ${displacement / step}`);
  }
});

test('a speed profile stops in finite time and holds direction through dwell', () => {
  const track = { path: linear, orientation: { mode: 'upright' }, motion: {
    mode: 'spatial-speed', points: [{ distance: 0, speed: 2 }, { distance: 5, speed: 0, dwell: 3 },
      { distance: 10, speed: 2 }],
  } };
  assert.equal(compilePath(track).duration, 13);
  const pose = sample(track);
  assert.equal(pose(2).position.z, -3.2);
  for (const time of [5, 6, 7, 8]) assert.equal(pose(time).position.z, -5);
  assert.ok(pose(9).position.z < -5);
  assert.ok(forward.clone().applyQuaternion(pose(6).rotation).z < -0.99);
  assert.ok(forward.clone().applyQuaternion(pose(6, -1).rotation).z > 0.99);
  assert.throws(() => compilePath({ ...track, motion: { mode: 'spatial-speed',
    points: [{ distance: 0, speed: 0 }, { distance: 10, speed: 0 }],
  } }), /positive speed/);
});

test('distance-time keeps precise key times, including ping-pong endpoint holds', () => {
  const track = { path: linear, loop: 'ping-pong', motion: {
    mode: 'distance-time', units: 'normalized', keyframes: [
      { time: 0, distance: 0, easing: 'ease-in' }, { time: 2, distance: 0.5 },
      { time: 4, distance: 1 }, { time: 6, distance: 1 },
    ],
  } };
  const pose = sample(track);
  assert.equal(compilePath(track).duration, 6);
  assert.equal(pose(1).position.z, -1.25);
  assert.equal(pose(2).position.z, -5);
  assert.equal(pose(5).position.z, -10);
  const playing = { ...track, duration: 6, playback: { status: 'playing', anchor: 0, phase: 0, speed: 1 } };
  assert.equal(playbackAt(playing, 5900).direction, 1);
  assert.equal(playbackAt(playing, 6100).direction, -1);
  assert.ok(Math.abs(playbackAt(playing, 6100).time - 3.9) < 1e-9);
  assert.equal(playbackAt(playing, 10000).time, 0);
});

test('vertical upright heading and authored path persistence are deterministic', () => {
  const saved = { id: 'path', startup: 'paused', targetId: 'box', property: 'position', space: 'world', easing: 'linear', speed: 1, loop: 'once',
    path: { ...linear, points: [[0, 0, 0], [0, 10, 0]] },
    motion: { mode: 'constant-speed', speed: 2 }, orientation: { mode: 'upright' },
  };
  const tracks = restoreAnimations([saved], [{ id: 'box', type: 'box' }]);
  const track = tracks.get('path');
  assert.equal(track.duration, 5);
  assert.deepEqual(track.playback, { status: 'paused', phase: 0, anchor: 0, speed: 1 });
  assert.deepEqual(saveAnimations(tracks), [saved]);
  for (const loop of ['repeat', 'ping-pong']) {
    const definition = { ...saved, loop, startup: 'playing' };
    const restored = restoreAnimations([definition], [{ id: 'box', type: 'box' }]);
    const playing = restored.get('path');
    assert.equal(playing.playback.phase, 0);
    assert.equal(playing.playback.status, 'playing');
    const playhead = playbackAt(playing, playing.playback.anchor + 500).time;
    assert.ok(Math.abs(playhead - 0.5) < 1e-9);
    assert.deepEqual(saveAnimations(restored), [definition]);
  }
  const pose = sample(track);
  assert.ok(forward.clone().applyQuaternion(pose(1).rotation).angleTo(forward) < 1e-8);
  assert.ok(forward.clone().applyQuaternion(pose(4, -1).rotation).angleTo(forward.clone().negate()) < 1e-8);
});

test('distance roll interpolates unwrapped angles and rejects invalid banks', () => {
  const track = { path: linear, motion: { mode: 'constant-speed', speed: 2 } };
  const bank = (degrees, interpolation = 'linear', distance = 10) => ({
    mode: 'tangent', roll: { interpolation, points: [{ distance: 0, degrees: 0 }, { distance, degrees }] },
  });
  const pose = sample({ ...track, orientation: bank(720) });
  assert.ok(pose(1.25).rotation.angleTo(new Quaternion().setFromAxisAngle(forward, Math.PI)) < 1e-6);
  const smooth = sample({ ...track, orientation: bank(90, 'smooth') });
  assert.ok(smooth(1.25).rotation.angleTo(new Quaternion().setFromAxisAngle(forward, 0.15625 * Math.PI / 2)) < 1e-6);
  for (const orientation of [bank(10, 'linear', 0), bank(10, 'linear', 11), { ...bank(10), mode: 'upright' }]) {
    assert.throws(() => compilePath({ ...track, orientation }), /Roll/);
  }
  const path = { interpolation: 'catmull-rom', closed: true,
    points: [[0, 0, 0], [0, 3, -10], [10, 0, -10], [10, 1, 0]] };
  assert.throws(() => compilePath({ ...track, path, orientation: bank(90) }), /seam/);
  const closed = { ...track, path, orientation: bank(360) };
  const loop = sample(closed);
  assert.ok(loop(0).rotation.angleTo(loop(compilePath(closed).duration).rotation) < 1e-6);
});
