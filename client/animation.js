import { AdditiveAnimationBlendMode, AnimationClip, AnimationMixer, Color, ColorKeyframeTrack, LoopOnce,
  Matrix3, Matrix4, NormalAnimationBlendMode, Object3D, Quaternion, QuaternionKeyframeTrack,
  Vector3, VectorKeyframeTrack } from 'three';

import { compilePath, createPathEvaluator, easings, samplePathMotion } from './path-animation.js';

import { indexPlayers, selectPlayers } from './animation-player.js';
import { OperationError } from './operations.js';

const origin = [0, 0, 0];

export function playbackAt(track, now, result = {}) {
  const { duration: limit, loop, playback } = track;
  const duration = limit ?? Infinity;
  const elapsed = playback.status === 'playing' ? Math.max(0, now - playback.anchor) * playback.speed / 1000 : 0;
  let phase = playback.phase + elapsed;
  const path = track.path && loop === 'ping-pong' ? compilePath(track) : null;
  const reverseSpan = path ? path.reverseStart - path.reverseEnd : duration;
  if (loop === 'repeat' && (phase > duration || (elapsed > 0 && phase === duration))) phase %= duration;
  else if (loop === 'ping-pong' && (!path || phase > duration)) {
    phase %= duration + reverseSpan;
  } else if (loop === 'once') phase = Math.min(phase, duration);
  const reverse = loop === 'ping-pong' && (phase > duration || (phase === duration && !path));
  result.phase = phase;
  result.time = reverse ? (path?.reverseStart ?? duration) - (phase - duration) : phase;
  result.direction = reverse ? -1 : 1;
  result.status = playback.status === 'playing' && loop === 'once' && phase >= duration
    ? 'completed' : playback.status;
  return result;
}

export function completedBetween(track, previousTime, now) {
  if (!track || track.loop !== 'once' || track.duration == null) return false;
  const { status, phase, anchor, speed } = track.playback;
  if (status !== 'playing' || phase >= track.duration) return false;
  const end = anchor + (track.duration - phase) * 1000 / speed;
  return previousTime < end && end <= now;
}

export function entityMatrix(entity, evaluator, tracks, now, parentWorld) {
  evaluator.evaluate(entity, tracks, now, parentWorld);
  return new Matrix4().compose(evaluator.geometryPosition(entity.pivot), evaluator.rotation, evaluator.scale);
}

export function sampleClipChannel(track, playback, routeSamples, result) {
  result.time = playback.time;
  result.stopWeight = 0;
  result.routed = Boolean(track.drive);
  if (!track.drive) return result;
  let sample = routeSamples.get(track.drive);
  if (!sample) {
    sample = {};
    routeSamples.set(track.drive, sample);
  }
  if (sample.time !== playback.time || sample.playDirection !== playback.direction) {
    samplePathMotion(track.drive, playback, sample);
    sample.time = playback.time;
    sample.playDirection = playback.direction;
  }
  const { segment, index, elapsed, distance, stationary } = sample;
  const { from, to, mode, cycles = 1, metersPerCycle, stop } = track.phases[index];
  const span = segment.to - segment.from;
  const traveled = distance - segment.from;
  const fraction = mode === 'distance' ? traveled / span : elapsed / segment.duration;
  const count = metersPerCycle === undefined ? cycles : span / metersPerCycle;
  let phase = fraction * count;
  const fullCycles = Math.floor(count);
  if (stop?.mode === 'finish' && count > fullCycles && phase > fullCycles) {
    phase = fullCycles + (phase - fullCycles) / (count - fullCycles);
  }
  const progress = fraction >= 1 && Number.isInteger(phase) ? 1 : phase % 1;
  result.time = from + (to - from) * progress;
  result.phase = phase;
  result.segment = index;
  result.distance = distance;
  result.stationary = stationary;
  if (stop?.mode === 'blend') {
    result.stopWeight = easings['ease-in-out'](Math.max(0, Math.min(1, 1 - (span - traveled) / stop.distance)));
    result.stopTime = stop.pose;
  }
  return result;
}

// Both imported and authored channels use native actions. Sample at explicit
// times so seeking, control input, server queries and route dwells all agree.
export function createPoseMixer(root, compile) {
  const mixer = new AnimationMixer(root);
  const bindings = new Map();
  const state = {}, sample = {};
  const routes = new WeakMap();
  let indexed;
  function bind(track) {
    const clip = compile(track);
    const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
    action.paused = true;
    action.clampWhenFinished = true;
    return action;
  }
  return {
    evaluate(tracks, now, weight) {
      if (indexed !== tracks) {
        indexed = tracks;
        for (const [track, binding] of bindings) {
          if (tracks.includes(track)) continue;
          for (const action of [binding.main, binding.stop]) {
            if (!action) continue;
            action.stop();
            mixer.uncacheClip(action.getClip());
          }
          bindings.delete(track);
        }
        for (const track of tracks) {
          if (!bindings.has(track)) bindings.set(track, { main: bind(track) });
        }
      }
      for (const [track, binding] of bindings) {
        sampleClipChannel(track, playbackAt(track, now, state), routes, sample);
        const amount = weight?.(track, now) ?? track.weight ?? 1;
        binding.main.time = sample.time;
        binding.main.setEffectiveWeight(amount * (1 - sample.stopWeight));
        if (sample.stopWeight) {
          binding.stop ??= bind(track);
          binding.stop.time = sample.stopTime;
        }
        binding.stop?.setEffectiveWeight(amount * sample.stopWeight);
      }
      mixer.update(0);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    },
  };
}

// Three's default key buffer precision loses small offsets on long timelines.
// Use doubles for author-specified values and preserve outgoing segment easing.
function authored(Base) {
  class Track extends Base {
    InterpolantFactoryMethodLinear(result) {
      const sampler = super.InterpolantFactoryMethodLinear(result);
      const interpolate = sampler.interpolate_;
      const { frames, easing, angle } = this;
      sampler.interpolate_ = function (index, start, time, end) {
        const fraction = easings[frames[index - 1].easing ?? easing ?? 'linear']((time - start) / (end - start));
        if (angle) {
          const a = frames[index - 1].value;
          return angle(a + (frames[index].value - a) * fraction, this.resultBuffer);
        }
        return interpolate.call(this, index, start, start + (end - start) * fraction, end);
      };
      return sampler;
    }
  }
  Track.prototype.TimeBufferType = Track.prototype.ValueBufferType = Float64Array;
  return Track;
}

const vectorTrack = authored(VectorKeyframeTrack);
const rotationTrack = authored(QuaternionKeyframeTrack);
const colorTrack = authored(ColorKeyframeTrack);

function transformClip(track, base) {
  const { keyframes: frames, property, axis, space, easing } = track;
  const additive = track.blend === 'additive';
  const times = frames.map(frame => frame.time);
  const turn = new Quaternion(), vector = new Vector3();
  const forward = axis && new Vector3().fromArray(axis);
  const parent = space === 'parent' || space === 'world';
  const inverse = base.quaternion.clone().invert();
  function orient(value, buffer) {
    if (forward) turn.setFromAxisAngle(forward, value);
    else turn.fromArray(value);
    if (parent) turn.premultiply(inverse).multiply(base.quaternion);
    return turn.toArray(buffer);
  }
  const values = frames.flatMap(({ value }) => {
    if (property === 'rotation') return orient(value);
    if (property === 'color') {
      const color = new Color(value);
      if (additive) return [color.r - base.color.r, color.g - base.color.g, color.b - base.color.b];
      return color.toArray();
    }
    if (typeof value === 'number') vector.setScalar(value);
    else vector.fromArray(value);
    if (additive && property === 'scale') vector.subScalar(1);
    return vector.toArray();
  });
  const Type = property === 'rotation' ? rotationTrack : property === 'color' ? colorTrack : vectorTrack;
  const channel = new Type(property === 'rotation' ? '.quaternion' : '.' + property, times, values);
  Object.assign(channel, { frames, easing, angle: forward && orient });
  return new AnimationClip('', times.at(-1), [channel], additive ? AdditiveAnimationBlendMode : NormalAnimationBlendMode);
}

export function createTransformEvaluator({ materialColor = false, trackWeight } = {}) {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const vector = new Vector3();
  const playback = {};
  const inverse = new Matrix4();
  const parentLinear = new Matrix3();
  const color = materialColor ? new Color() : null;
  const evaluatePath = createPathEvaluator();
  const poses = new WeakMap();

  function poseFor(object, tracks) {
    let pose = poses.get(object);
    if (!pose || !rotation.equals(pose.base.quaternion) || (color && !color.equals(pose.base.color))) {
      const root = new Object3D();
      root.color = color?.clone();
      const base = { quaternion: rotation.clone(), color: root.color?.clone() };
      pose = { root, base, mixer: createPoseMixer(root, track => transformClip(track, base)) };
      poses.set(object, pose);
    }
    if (pose.source !== tracks) {
      pose.source = tracks;
      pose.channels = tracks.filter(track => track.keyframes && (color || track.property !== 'color'));
    }
    return pose;
  }

  return {
    position, rotation, scale, color,
    evaluate(object, tracks, now, parentWorld) {
      position.fromArray(object.position);
      rotation.fromArray(object.rotation);
      if (typeof object.scale === 'number') scale.setScalar(object.scale);
      else scale.fromArray(object.scale);
      if (color && object.material) color.set(object.material.color);
      if (tracks.some(track => track.keyframes)) {
        const { root, channels, mixer } = poseFor(object, tracks);
        mixer.evaluate(channels, now, trackWeight);
        position.add(root.position);
        rotation.multiply(root.quaternion);
        scale.multiply(root.scale);
        if (color) color.copy(root.color);
      }
      for (const track of tracks) {
        if (!track.path && !track.translation) continue;
        playbackAt(track, now, playback);
        if (track.path) evaluatePath(track, playback, position, rotation, parentWorld);
        else {
          vector.fromArray(track.translation.direction).multiplyScalar(playback.time * track.translation.speed);
          if (parentWorld) vector.applyMatrix3(parentLinear.setFromMatrix4(inverse.copy(parentWorld).invert()));
          position.add(vector);
        }
      }
    },
    geometryPosition(pivot = origin) {
      return vector.fromArray(pivot).multiply(scale).applyQuaternion(rotation).negate().add(position);
    },
  };
}

export function animationWeightSelection(action, tracks, players = indexPlayers(tracks.values())) {
  function channels(id) {
    const [player] = selectPlayers(players, tracks, { id });
    if (!player) throw new OperationError('ANIMATION_NOT_FOUND', 'Select an animation player.');
    return player.channels.filter(row => row.keyframes || row.modelClip);
  }
  const all = channels(action.target);
  const mask = action.targets && new Set(action.targets);
  const selected = mask ? all.filter(row => mask.has(row.targetId)) : all;
  if (!selected.length || (mask && (mask.size !== action.targets.length ||
      [...mask].some(id => !selected.some(row => row.targetId === id))))) {
    throw new OperationError('INVALID_PARAMETERS', 'The mask must name distinct entities with channels in the target clip.');
  }
  if (action.type !== 'animation.crossfade') return { selected };
  const source = channels(action.from);
  const pairs = selected.map(to => ({
    to, from: source.find(row => row.targetId === to.targetId && row.property === to.property),
  }));
  if (pairs.some(({ to, from }) => !from || to.id === from.id)) {
    throw new OperationError('INVALID_PARAMETERS', 'Crossfade requires matching source and destination channels in distinct clips.');
  }
  return { selected, pairs };
}

export function controlPlayback(track, operation, now, time) {
  const { phase, status } = playbackAt(track, now);
  const anchor = (nextPhase, nextStatus) => ({
    ...track, playback: { phase: nextPhase, status: nextStatus, anchor: now, speed: track.speed },
  });
  switch (operation) {
    case 'restart': return anchor(0, 'playing');
    case 'stop': return anchor(0, 'paused');
    case 'pause': return anchor(phase, status === 'completed' ? status : 'paused');
    case 'play': return anchor(status === 'completed' ? 0 : phase, 'playing');
    case 'resume': return status === 'paused' ? anchor(phase, 'playing') : track;
    case 'seek': return anchor(time, status === 'playing' ? status : 'paused');
  }
}
