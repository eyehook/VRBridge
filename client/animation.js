import { Color, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';

import { compilePath, createPathEvaluator, easings } from './path-animation.js';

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

export function createTransformEvaluator({ materialColor = false } = {}) {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const vector = new Vector3();
  const other = new Vector3();
  const turn = new Quaternion();
  const endpoint = new Quaternion();
  const playback = {};
  const inverse = new Matrix4();
  const parentLinear = new Matrix3();
  const colors = new WeakMap();
  const color = materialColor ? new Color() : null;
  function readColor(source, value) {
    if (!colors.has(source)) colors.set(source, new Color(value));
    return colors.get(source);
  }
  const evaluatePath = createPathEvaluator();
  return {
    position, rotation, scale, color,
    evaluate(object, tracks, now, parentWorld) {
      position.fromArray(object.position);
      rotation.fromArray(object.rotation);
      if (typeof object.scale === 'number') scale.setScalar(object.scale);
      else scale.fromArray(object.scale);
      if (color && object.material) color.copy(readColor(object.material, object.material.color));
      for (const track of tracks) {
        if (track.property === 'color' && !color) continue;
        playbackAt(track, now, playback);
        if (track.path) {
          evaluatePath(track, playback, position, rotation, parentWorld);
          continue;
        }
        const { time } = playback;
        if (track.translation) {
          vector.fromArray(track.translation.direction).multiplyScalar(time * track.translation.speed);
          if (parentWorld) vector.applyMatrix3(parentLinear.setFromMatrix4(inverse.copy(parentWorld).invert()));
          position.add(vector);
          continue;
        }
        const frames = track.keyframes;
        let low = 0;
        let high = frames.length - 1;
        while (high - low > 1) {
          const middle = (low + high) >> 1;
          if (frames[middle].time <= time) low = middle;
          else high = middle;
        }
        const start = frames[low];
        const end = frames[high];
        const fraction = time >= end.time ? 1
          : easings[start.easing ?? track.easing]((time - start.time) / (end.time - start.time));
        if (track.property === 'color') {
          color.lerpColors(readColor(start, start.value), readColor(end, end.value), fraction);
        } else if (track.property === 'rotation') {
          if (track.axis) {
            const angle = start.value + (end.value - start.value) * fraction;
            turn.setFromAxisAngle(vector.fromArray(track.axis), angle);
          } else {
            turn.fromArray(start.value).slerp(endpoint.fromArray(end.value), fraction);
          }
          if (track.space === 'world' || track.space === 'parent') rotation.premultiply(turn);
          else rotation.multiply(turn);
        } else if (track.property === 'scale' && typeof start.value === 'number') {
          scale.multiplyScalar(start.value + (end.value - start.value) * fraction);
        } else {
          vector.fromArray(start.value).lerp(other.fromArray(end.value), fraction);
          if (track.property === 'position') position.add(vector);
          else scale.multiply(vector);
        }
      }
    },
    geometryPosition(pivot = origin) {
      return vector.fromArray(pivot).multiply(scale).applyQuaternion(rotation).negate().add(position);
    },
  };
}

export function synchronizedTracks(selected, tracks) {
  const syncIds = new Set(selected.map(track => track.syncId).filter(Boolean));
  if (!syncIds.size) return selected;
  const ids = new Set(selected.map(track => track.id));
  return [...tracks.values()].filter(track => ids.has(track.id) || syncIds.has(track.syncId));
}

export function controlPlayback(track, operation, now, time) {
  const { phase, status } = playbackAt(track, now);
  const anchor = (nextPhase, nextStatus) => ({
    ...track, playback: { phase: nextPhase, status: nextStatus, anchor: now, speed: track.speed },
  });
  switch (operation) {
    case 'pause': return anchor(phase, status === 'completed' ? status : 'paused');
    case 'play': return anchor(status === 'completed' ? 0 : phase, 'playing');
    case 'resume': return status === 'paused' ? anchor(phase, 'playing') : track;
    case 'seek': return anchor(time, status === 'playing' ? status : 'paused');
  }
}
