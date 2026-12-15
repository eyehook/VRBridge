import { AnimationClip, Matrix4, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { createTransformEvaluator } from '../client/animation.js';
import { OperationError } from '../client/operations.js';
import { entityMatrix, groupParentId, parentMatrix } from './hierarchy.js';

const framesPerSecond = 30;
const maxNodeSamples = 1_000_000;
const noTracks = [];
const properties = [
  ['position', VectorKeyframeTrack],
  ['quaternion', QuaternionKeyframeTrack],
  ['scale', VectorKeyframeTrack],
];

export function bakeGlbAnimations(objects, nodes, tracks, mode, warn) {
  const relevant = new Set(nodes.keys());
  for (const id of relevant) {
    const parent = groupParentId(objects.get(id));
    if (parent) relevant.add(parent);
  }
  const clips = [];
  const names = new Set();
  const evaluator = createTransformEvaluator();
  const local = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  let nodeSamples = 0;

  for (const members of Map.groupBy(tracks, track => track.syncId ?? track.id).values()) {
    const authored = members[0];
    const channels = members.filter(track => {
      if (!relevant.has(track.targetId)) return false;
      const entity = objects.get(track.targetId);
      if (track.property === 'color') {
        warn(entity, 'Material color animation was omitted.');
        return false;
      }
      if (mode === 'in-place' && (track.path || track.translation)) return false;
      if (track.duration == null) {
        warn(entity, 'Indefinite translation was omitted.');
        return false;
      }
      return true;
    });
    if (!channels.length) continue;
    const byTarget = Map.groupBy(channels.map(track => ({
      ...track, playback: { status: 'paused', phase: 0, anchor: 0, speed: track.speed },
    })), track => track.targetId);
    for (const target of byTarget.values()) {
      target.sort((a, b) => (a.layer?.order ?? 0) - (b.layer?.order ?? 0));
    }
    const affected = new Set(byTarget.keys());
    const dependsOnTracks = new Map();
    function affectedByTracks(id) {
      if (!dependsOnTracks.has(id)) {
        const parent = groupParentId(objects.get(id));
        dependsOnTracks.set(id, affected.has(id) || Boolean(parent && affectedByTracks(parent)));
      }
      return dependsOnTracks.get(id);
    }
    const animatedNodes = [...nodes].filter(([id]) => affectedByTracks(id));
    if (!animatedNodes.length) continue;

    const count = Math.max(1, Math.ceil(authored.duration * framesPerSecond));
    nodeSamples += (count + 1) * animatedNodes.length;
    if (nodeSamples > maxNodeSamples) {
      throw new OperationError('INVALID_PARAMETERS', 'Animation export exceeds the sample limit. Export fewer objects or shorter clips.');
    }
    const times = Float32Array.from({ length: count + 1 }, (_, index) => index * authored.duration / count);
    const samples = animatedNodes.map(([id, node]) => ({
      id, node, values: [[], [], []],
    }));
    const frames = new Map();
    function world(id) {
      if (!frames.has(id)) {
        const entity = objects.get(id);
        const frame = parentMatrix(entity.parent, world, parentId => objects.get(parentId).pivot);
        frames.set(id, frame.multiply(entityMatrix(entity, evaluator, byTarget.get(id) ?? noTracks, 0, frame)));
      }
      return frames.get(id);
    }

    for (let index = 0; index <= count; index++) {
      const time = index * authored.duration / count;
      for (const target of byTarget.values()) for (const track of target) track.playback.phase = time;
      frames.clear();
      for (const { id, values } of samples) {
        const parent = groupParentId(objects.get(id));
        const matrix = world(id);
        if (nodes.has(parent)) local.copy(world(parent)).invert().multiply(matrix);
        else local.copy(matrix);
        local.decompose(position, rotation, scale);
        rotation.normalize();
        // Keep neighboring quaternion samples on the same hemisphere.
        const turns = values[1];
        if (turns.length && rotation.x * turns.at(-4) + rotation.y * turns.at(-3) +
            rotation.z * turns.at(-2) + rotation.w * turns.at(-1) < 0) {
          rotation.set(-rotation.x, -rotation.y, -rotation.z, -rotation.w);
        }
        values[0].push(...position.toArray());
        turns.push(...rotation.toArray());
        values[2].push(...scale.toArray());
      }
    }
    const keyframes = [];
    for (const { node, values } of samples) {
      node.matrix.decompose(position, rotation, scale);
      const rest = [position, rotation, scale].map(value => value.toArray());
      for (const [index, [property, Track]] of properties.entries()) {
        const base = rest[index];
        const samples = values[index];
        if (samples.some((value, i) => Math.abs(value - base[i % base.length]) > 1e-6)) {
          keyframes.push(new Track(node.uuid + '.' + property, times, samples));
        }
      }
    }
    if (keyframes.length) {
      const base = authored.name || 'Animation';
      let name = base;
      for (let suffix = 2; names.has(name); suffix++) name = base + ' ' + suffix;
      names.add(name);
      clips.push(new AnimationClip(name, authored.duration, keyframes));
    }
  }
  return clips;
}
