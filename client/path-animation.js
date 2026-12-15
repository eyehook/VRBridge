import { Matrix4, Quaternion, Vector3 } from 'three';

const up = new Vector3(0, 1, 0);
const forward = new Vector3(0, 0, -1);
const epsilon = 1e-8;
const geometries = new WeakMap();
const compiled = new WeakMap();
const profiles = new WeakMap();

function interval(samples, value, key) {
  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (samples[middle][key] <= value) low = middle;
    else high = middle;
  }
  return low;
}

function createSpline(points, closed, count) {
  const coefficients = [];
  const pointAt = index => points[(index + points.length) % points.length];
  for (let i = 0; i < count; i++) {
    const start = pointAt(i);
    const end = pointAt(i + 1);
    const before = closed || i > 0 ? pointAt(i - 1) : start.clone().multiplyScalar(2).sub(end);
    const after = closed || i + 2 < points.length ? pointAt(i + 2) : end.clone().multiplyScalar(2).sub(start);
    const left = Math.sqrt(start.distanceTo(before));
    const middle = Math.sqrt(start.distanceTo(end));
    const right = Math.sqrt(end.distanceTo(after));
    const chord = end.clone().sub(start);
    const startTangent = start.clone().sub(before).multiplyScalar(1 / left)
      .addScaledVector(end.clone().sub(before), -1 / (left + middle))
      .addScaledVector(chord, 1 / middle).multiplyScalar(middle);
    const endTangent = chord.clone().multiplyScalar(1 / middle)
      .addScaledVector(after.clone().sub(start), -1 / (middle + right))
      .addScaledVector(after.clone().sub(end), 1 / right).multiplyScalar(middle);
    coefficients.push({
      start, startTangent,
      quadratic: chord.clone().multiplyScalar(3).addScaledVector(startTangent, -2).sub(endTangent),
      cubic: chord.multiplyScalar(-2).add(startTangent).add(endTangent),
    });
  }
  return (t, position, heading) => {
    const parameter = t * count;
    const index = Math.min(count - 1, Math.floor(parameter));
    const u = parameter - index;
    const { start, startTangent, quadratic, cubic } = coefficients[index];
    position.copy(start).addScaledVector(startTangent, u).addScaledVector(quadratic, u * u)
      .addScaledVector(cubic, u * u * u);
    if (heading) heading.copy(startTangent).addScaledVector(quadratic, 2 * u).addScaledVector(cubic, 3 * u * u).normalize();
    return position;
  };
}

function geometry(path) {
  if (geometries.has(path)) return geometries.get(path);
  const { closed, interpolation } = path;
  const points = path.points.map(point => new Vector3().fromArray(point));
  const count = points.length - (closed ? 0 : 1);
  for (let i = 0; i < count; i++) {
    if (points[i].distanceTo(points[(i + 1) % points.length]) <= epsilon) {
      throw new Error('Consecutive path points must be distinct, including across the closing seam.');
    }
  }
  if (closed && interpolation === 'catmull-rom' && points.length < 3) {
    throw new Error('A closed Catmull-Rom spline requires at least three points.');
  }
  const curve = interpolation === 'catmull-rom' ? createSpline(points, closed, count) : null;
  const samples = [{ t: 0, distance: 0 }];
  let length = 0;
  function append(t, distance) {
    if (distance <= 0) return;
    length += distance;
    samples.push({ t, distance: length });
  }
  const point = t => curve(t, new Vector3());
  function subdivide(a, b, start, end, depth) {
    const middle = (a + b) / 2;
    const mid = point(middle);
    const left = start.distanceTo(mid);
    const right = mid.distanceTo(end);
    const total = left + right;
    // Bound both chord error and the error from assuming linear distance within a sample.
    if (depth < 5 && (total - start.distanceTo(end) > total * 1e-5 ||
        Math.abs(left - right) > total * 0.005)) {
      subdivide(a, middle, start, mid, depth + 1);
      subdivide(middle, b, mid, end, depth + 1);
    } else {
      append(middle, left);
      append(b, right);
    }
  }
  for (let i = 0; i < count; i++) {
    if (!curve) append((i + 1) / count, points[i].distanceTo(points[(i + 1) % points.length]));
    else {
      for (let j = 0; j < 4; j++) {
        const a = (i + j / 4) / count;
        const b = (i + (j + 1) / 4) / count;
        subdivide(a, b, point(a), point(b), 0);
      }
    }
  }
  if (!(length > epsilon)) throw new Error('The path must have positive length.');
  function locate(distance, direction) {
    if (!curve && closed && distance === 0 && direction < 0) return samples.length - 2;
    if (!curve && closed && distance === length && direction > 0) return 0;
    const index = interval(samples, distance, 'distance');
    return !curve && direction < 0 && index > 0 && samples[index].distance === distance ? index - 1 : index;
  }
  function evaluate(distance, index, position, heading) {
    const a = samples[index];
    const b = samples[index + 1];
    const fraction = Math.max(0, Math.min(1, (distance - a.distance) / (b.distance - a.distance)));
    if (curve) {
      const t = a.t + (b.t - a.t) * fraction;
      curve(t, position, heading);
    } else {
      const start = points[index];
      const end = points[(index + 1) % points.length];
      if (closed && ((distance === length && index === 0) || (distance === 0 && index === count - 1))) {
        position.copy(points[0]);
      } else position.lerpVectors(start, end, fraction);
      if (heading) heading.subVectors(end, start).normalize();
    }
  }
  const result = { length, samples, locate, evaluate, curve };
  geometries.set(path, result);
  return result;
}

function boundDistance(path, length, distance) {
  if (!path.closed) return Math.max(0, Math.min(length, distance));
  const remainder = distance % length;
  return remainder < 0 ? remainder + length : remainder;
}

export function pathLength(path) {
  return geometry(path).length;
}

export function samplePath(path, distances, orientation) {
  const definition = geometry(path);
  const position = new Vector3();
  const tangent = new Vector3();
  const rotate = orientation && orientation.mode !== 'independent';
  const oriented = orientation && compileOrientation(path, orientation, definition);
  const evaluate = rotate && createFrameEvaluator();
  const rotation = new Quaternion();
  return distances.map(requestedDistance => {
    const distance = boundDistance(path, definition.length, requestedDistance);
    definition.evaluate(distance, definition.locate(distance, 1), position, tangent);
    const sample = { distance, position: position.toArray(), tangent: tangent.toArray() };
    if (rotate) {
      evaluate(oriented, 'world', distance, 1, false, position, rotation);
      sample.rotation = rotation.toArray();
    }
    return sample;
  });
}

export const easings = {
  linear: t => t,
  'ease-in': t => t * t,
  'ease-out': t => t * (2 - t),
  'ease-in-out': t => t * t * (3 - 2 * t),
  step: () => 0,
};

function motion(track, length) {
  const { mode, units = 'meters', points, keyframes, speed } = track.motion;
  const distance = value => {
    if (units === 'normalized' && value > 1) throw new Error('Normalized distances must be within zero and one.');
    const meters = units === 'normalized' ? value * length : value;
    if (meters > length + Math.max(1e-8, length * 1e-9)) throw new Error('Motion distance exceeds the path length.');
    return Math.min(length, meters);
  };
  if (mode === 'constant-speed') {
    return [{ time: 0, duration: length / speed, from: 0, to: length, easing: easings.linear }];
  }
  if (mode === 'distance-time') {
    return keyframes.slice(0, -1).map((frame, index) => {
      const next = keyframes[index + 1];
      const from = distance(frame.distance);
      const to = distance(next.distance);
      if (keyframes[0].time !== 0 || next.time <= frame.time || to < from) {
        throw new Error('Distance-time keyframes must start at time zero with increasing times and nondecreasing distances.');
      }
      return { time: frame.time, duration: next.time - frame.time, from, to,
        easing: easings[frame.easing ?? track.easing ?? 'linear'] };
    });
  }
  const locations = points.map(point => ({ ...point, distance: distance(point.distance) }));
  const first = locations[0];
  const last = locations.at(-1);
  if (first.distance !== 0 || Math.abs(last.distance - length) > Math.max(1e-8, length * 1e-9)) {
    throw new Error('Spatial speed profiles must start at zero and end at the full path length.');
  }
  last.distance = length;
  if (track.path.closed && (first.speed !== last.speed || (first.dwell && last.dwell))) {
    throw new Error('A closed path needs matching seam speeds and at most one authored seam dwell.');
  }
  const segments = [];
  let time = 0;
  for (let i = 0; i < locations.length; i++) {
    const point = locations[i];
    if (point.dwell && point.speed !== 0) throw new Error('A dwell requires zero speed.');
    // For closed paths, place a seam dwell at the end of the circuit.
    const dwell = track.path.closed && i === 0 ? 0
      : point.dwell || (track.path.closed && point === last ? first.dwell : 0);
    if (dwell) {
      segments.push({ time, duration: dwell, from: point.distance, to: point.distance, easing: easings.linear });
      time += dwell;
    }
    const next = locations[i + 1];
    if (!next) break;
    const span = next.distance - point.distance;
    const sum = point.speed + next.speed;
    if (span <= 0 || sum <= 0) throw new Error('Speed points must increase in distance, with a positive speed at either end of each interval.');
    const duration = 2 * span / sum;
    segments.push({ time, duration, from: point.distance, to: next.distance, speed: point.speed,
      acceleration: (next.speed - point.speed) / duration });
    time += duration;
  }
  return segments;
}

function projectedUp(normal, heading) {
  normal.addScaledVector(heading, -normal.dot(heading));
  if (normal.lengthSq() < epsilon) {
    normal.set(1, 0, 0).addScaledVector(heading, -heading.x);
  }
  return normal.normalize();
}

function transportedNormals(path, definition, reference) {
  const { samples, length } = definition;
  const position = new Vector3();
  const last = new Vector3();
  const tangent = new Vector3();
  const turn = new Quaternion();
  const normals = [];
  for (const [i, sample] of samples.entries()) {
    definition.evaluate(sample.distance, Math.min(i, samples.length - 2), position, tangent);
    if (!tangent.lengthSq()) throw new Error('Cannot orient along a spline cusp.');
    normals.push(i === 0 ? projectedUp(reference.clone(), tangent)
      : projectedUp(normals[i - 1].clone().applyQuaternion(turn.setFromUnitVectors(last, tangent)), tangent));
    last.copy(tangent);
  }
  if (path.closed) {
    const end = normals.at(-1);
    const start = normals[0];
    const correction = Math.atan2(last.dot(tangent.crossVectors(end, start)), end.dot(start));
    for (const [i, sample] of samples.entries()) {
      definition.evaluate(sample.distance, Math.min(i, samples.length - 2), position, tangent);
      normals[i].applyAxisAngle(tangent, correction * sample.distance / length);
    }
  }
  return normals;
}

function compileProfile(track, length) {
  const previous = profiles.get(track.motion);
  if (previous?.path === track.path && previous.easing === track.easing) return previous;
  const segments = motion(track, length);
  const end = segments.at(-1);
  const duration = end.time + end.duration;
  if (!(duration > 0 && duration <= 86400) || segments.some(segment => !(segment.time + segment.duration > segment.time))) {
    throw new Error('Path duration must be positive and at most 86,400 seconds with distinguishable motion intervals.');
  }
  const firstMoving = segments.findIndex(segment => segment.from !== segment.to);
  const lastMoving = segments.findLastIndex(segment => segment.from !== segment.to);
  const reverseStart = lastMoving < 0 || lastMoving === segments.length - 1 ? duration : segments[lastMoving + 1].time;
  const reverseEnd = firstMoving < 0 ? duration : segments[firstMoving].time;
  const profile = { path: track.path, easing: track.easing, segments, duration, reverseStart, reverseEnd };
  profiles.set(track.motion, profile);
  return profile;
}

function compileRoll(roll, mode, closed, length) {
  if (!roll) return;
  if (mode !== 'tangent') throw new Error('Roll requires tangent orientation.');
  const { points, interpolation } = roll;
  const end = points.at(-1);
  if (end.distance > length + Math.max(1e-8, length * 1e-9) ||
      points.some((p, i) => i && p.distance <= points[i - 1].distance)) {
    throw new Error('Roll distances must increase strictly within the path length.');
  }
  if (closed && (end.degrees - points[0].degrees) % 360 !== 0) {
    throw new Error('Closed path roll must match at the seam modulo 360 degrees.');
  }
  return distance => {
    if (distance <= points[0].distance) return points[0].degrees;
    if (distance >= end.distance) return end.degrees;
    const i = interval(points, distance, 'distance');
    const a = points[i], b = points[i + 1];
    const t = (distance - a.distance) / (b.distance - a.distance);
    return a.degrees + (b.degrees - a.degrees) * (interpolation === 'smooth' ? easings['ease-in-out'](t) : t);
  };
}

export function compilePath(track) {
  const { path, orientation, easing } = track;
  const cacheKey = orientation ?? track.motion;
  const previous = compiled.get(cacheKey);
  if (previous?.path === path && previous.motion === track.motion && previous.easing === easing) return previous;
  const definition = geometry(path);
  const profile = compileProfile(track, definition.length);
  const result = { ...compileOrientation(path, orientation, definition), ...profile, motion: track.motion };
  compiled.set(cacheKey, result);
  return result;
}

function compileOrientation(path, orientation, definition) {
  const mode = orientation?.mode ?? 'independent';
  const reference = orientation?.up ? new Vector3().fromArray(orientation.up).normalize() : up;
  const axis = orientation?.forward ? new Vector3().fromArray(orientation.forward).normalize() : forward;
  if (!axis.lengthSq() || !reference.lengthSq()) throw new Error('Forward and up axes must be nonzero.');
  if (mode === 'upright' && Math.abs(axis.y) > epsilon) throw new Error('Upright orientation requires a horizontal local forward axis.');
  const normals = mode === 'tangent' && definition.curve ? transportedNormals(path, definition, reference) : null;
  const axisCorrection = new Quaternion().setFromUnitVectors(axis, forward);
  return { ...definition, mode, reference, normals, axisCorrection,
    roll: compileRoll(orientation?.roll, mode, path.closed, definition.length) };
}

// Shared by the path transform and distance-driven clip channels.
export function samplePathMotion(track, state, result) {
  const path = compilePath(track);
  const { segments } = path;
  const { time } = state;
  const index = time >= segments.at(-1).time ? segments.length - 1 : interval(segments, time, 'time');
  const segment = segments[index];
  const elapsed = Math.min(time - segment.time, segment.duration);
  const stationary = segment.from === segment.to;
  let { direction } = state;
  // Keep the incoming heading throughout a ping-pong endpoint hold.
  if (stationary && track.loop === 'ping-pong') {
    if (segment.time >= path.reverseStart) direction = 1;
    if (segment.time < path.reverseEnd && path.reverseEnd < path.duration) direction = -1;
  }
  const distance = elapsed === segment.duration ? segment.to
    : segment.easing ? segment.from + (segment.to - segment.from) * segment.easing(elapsed / segment.duration)
      : Math.max(segment.from, Math.min(segment.to, segment.from + elapsed * (segment.speed + segment.acceleration * elapsed / 2)));
  result.index = index;
  result.elapsed = elapsed;
  result.stationary = stationary;
  result.direction = direction;
  result.distance = distance;
  result.segment = segment;
  return path;
}

export function createPathEvaluator() {
  const evaluate = createFrameEvaluator();
  const sample = {};
  return (track, state, position, rotation, parentWorld, details) => {
    const path = samplePathMotion(track, state, sample);
    const { direction, stationary, segment, elapsed, distance: leadDistance } = sample;
    const distance = track.distanceOffset
      ? boundDistance(track.path, path.length, leadDistance + track.distanceOffset) : leadDistance;
    evaluate(path, track.space, distance, direction, stationary, position, rotation, parentWorld);
    if (details) {
      details.distance = distance;
      details.rollDegrees = path.roll?.(distance) ?? 0;
      const t = elapsed / segment.duration;
      const slope = segment.easing === easings['ease-in'] ? 2 * t
        : segment.easing === easings['ease-out'] ? 2 * (1 - t)
        : segment.easing === easings['ease-in-out'] ? 6 * t * (1 - t)
        : segment.easing === easings.step ? 0 : 1;
      details.speed = segment.easing ? slope * (segment.to - segment.from) / segment.duration
        : segment.speed + segment.acceleration * elapsed;
    }
  };
}

function createFrameEvaluator() {
  const heading = new Vector3();
  const normal = new Vector3();
  const right = new Vector3();
  const back = new Vector3();
  const basis = new Matrix4();
  const inverse = new Matrix4();
  const parentRotation = new Quaternion();
  return (path, space, distance, direction, stationary, position, rotation, parentWorld) => {
    const { mode } = path;
    const index = path.locate(distance, stationary ? -direction : direction);
    path.evaluate(distance, index, position, mode === 'independent' ? null : heading);
    if (space === 'world' && parentWorld) position.applyMatrix4(inverse.copy(parentWorld).invert());
    if (mode === 'independent') return;
    if (mode === 'upright') {
      if (space === 'parent' && parentWorld) heading.transformDirection(parentWorld);
      heading.y = 0;
      if (heading.lengthSq() < epsilon) {
        heading.copy(forward);
        if (space === 'parent' && parentWorld) heading.transformDirection(parentWorld);
        heading.y = 0;
        if (heading.lengthSq() < epsilon) heading.set(1, 0, 0);
      }
      heading.normalize();
      normal.copy(up);
    } else {
      if (path.normals) {
        const a = path.samples[index].distance;
        const b = path.samples[index + 1].distance;
        normal.lerpVectors(path.normals[index], path.normals[index + 1], (distance - a) / (b - a));
      } else normal.copy(path.reference);
      projectedUp(normal, heading);
      const degrees = path.roll?.(distance) ?? 0;
      if (degrees) normal.applyAxisAngle(heading, degrees * Math.PI / 180);
    }
    back.copy(heading).multiplyScalar(-direction);
    right.crossVectors(normal, back).normalize();
    normal.crossVectors(back, right);
    rotation.setFromRotationMatrix(basis.makeBasis(right, normal, back)).multiply(path.axisCorrection);
    if ((mode === 'upright' || space === 'world') && parentWorld) {
      basis.extractRotation(parentWorld);
      rotation.premultiply(parentRotation.setFromRotationMatrix(basis).invert());
    }
  };
}
