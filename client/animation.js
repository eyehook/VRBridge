import { Quaternion, Vector3 } from 'three';

const origin = [0, 0, 0];
const easings = {
  linear: t => t,
  'ease-in': t => t * t,
  'ease-out': t => t * (2 - t),
  'ease-in-out': t => t * t * (3 - 2 * t),
  step: () => 0,
};

export function playbackAt(track, now, result = {}) {
  const { duration, loop, playback } = track;
  const elapsed = playback.status === 'playing' ? Math.max(0, now - playback.anchor) * playback.speed / 1000 : 0;
  let phase = playback.phase + elapsed;
  if (loop === 'repeat' && (phase > duration || (elapsed > 0 && phase === duration))) phase %= duration;
  else if (loop === 'ping-pong') phase %= 2 * duration;
  else if (loop === 'once') phase = Math.min(phase, duration);
  const reverse = loop === 'ping-pong' && phase >= duration;
  result.phase = phase;
  result.time = reverse ? 2 * duration - phase : phase;
  result.direction = reverse ? -1 : 1;
  result.status = playback.status === 'playing' && loop === 'once' && phase >= duration
    ? 'completed' : playback.status;
  return result;
}

export function createTransformEvaluator() {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const vector = new Vector3();
  const other = new Vector3();
  const turn = new Quaternion();
  const endpoint = new Quaternion();
  const playback = {};
  return {
    position, rotation, scale,
    evaluate(object, tracks, now) {
      position.fromArray(object.position);
      rotation.fromArray(object.rotation);
      scale.fromArray(object.scale);
      for (const track of tracks) {
        const { time } = playbackAt(track, now, playback);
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
        if (track.property === 'rotation') {
          if (track.axis) {
            const angle = start.value + (end.value - start.value) * fraction;
            turn.setFromAxisAngle(vector.fromArray(track.axis), angle);
          } else {
            turn.fromArray(start.value).slerp(endpoint.fromArray(end.value), fraction);
          }
          if (track.space === 'world' || track.space === 'parent') rotation.premultiply(turn);
          else rotation.multiply(turn);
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
