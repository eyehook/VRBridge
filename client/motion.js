import { Vector3, Quaternion } from 'three';
import { OperationError, wasEdited } from './operations.js';
import { contactValue, behaviorLiveOperations, spatialTargets } from './behavior-schema.js';

const epsilon = 1e-9;
const axes = ['x', 'y', 'z'];
const zero = [0, 0, 0];

// In box coordinates the squared distance to the closest point is quadratic
// between consecutive face-plane crossings. This also covers edges and corners.
// A sphere target is a zero-sized box with its radius added to the sweep radius.
export function sweepSphere(p, v, half, radius, duration, normal, cuts = []) {
  cuts.length = 0;
  for (const axis of axes) {
    const x = p[axis], speed = v[axis], h = half[axis];
    const end = x + speed * duration;
    if (Math.min(x, end) > h + radius || Math.max(x, end) < -h - radius) return;
    if (!speed) continue;
    const lo = (-h - x) / speed, hi = (h - x) / speed;
    if (lo > 0 && lo < duration) cuts.push(lo);
    if (hi > 0 && hi < duration) cuts.push(hi);
  }
  cuts.sort((a, b) => a - b);
  cuts.push(duration);
  let start = 0;
  for (const end of cuts) {
    if (end <= start) continue;
    let a = 0, b = 0, c = -radius * radius;
    for (const axis of axes) {
      const x = p[axis], speed = v[axis], h = half[axis];
      const mid = x + speed * (start + end) / 2;
      if (Math.abs(mid) <= h) continue;
      const delta = x + speed * start - Math.sign(mid) * h;
      a += speed * speed;
      b += speed * delta;
      c += delta * delta;
    }
    const discriminant = b * b - a * c;
    if (c >= -epsilon * radius && b < 0 && discriminant > 0) {
      const t = start + Math.max(0, c / (Math.sqrt(discriminant) - b));
      if (t <= end + epsilon) {
        normal.copy(p).addScaledVector(v, t);
        for (const axis of axes) {
          const x = normal[axis];
          normal[axis] = x - Math.max(-half[axis], Math.min(half[axis], x));
        }
        normal.normalize();
        if (normal.dot(v) < -epsilon) return Math.min(end, t);
      }
    }
    start = end;
  }
}

function collider(trigger, target, index) {
  return { trigger, target, index, center: new Vector3(), previous: new Vector3(), velocity: new Vector3(),
    half: new Vector3(), rotation: new Quaternion(), inverse: new Quaternion(), scale: new Vector3() };
}

function sample(row, frame, dt) {
  row.available = Boolean(frame);
  if (!frame) {
    row.tracked = false;
    return;
  }
  frame.decompose(row.center, row.rotation, row.scale);
  row.inverse.copy(row.rotation).invert();
  row.center.fromArray(row.target.offset ?? zero).applyMatrix4(frame);
  if (!row.tracked || !dt) row.previous.copy(row.center);
  row.velocity.subVectors(row.center, row.previous).multiplyScalar(dt ? 1 / dt : 0);
  row.previous.copy(row.center);
  row.tracked = true;
  if (row.target.dimensions) row.half.fromArray(row.target.dimensions).multiply(row.scale).multiplyScalar(.5);
}

// Normalize in the collider frame at impact, before it finishes this step.
function normalizedContact(hit, point, remaining) {
  point.sub(hit.center).addScaledVector(hit.velocity, remaining).applyQuaternion(hit.inverse);
  if (hit.target.radius) point.divideScalar(hit.target.radius);
  else point.divide(hit.half);
  return point.clampScalar(-1, 1).toArray();
}

export function createMotions(resolve) {
  const owners = new Map();
  let states = new Map();
  const position = new Vector3(), relative = new Vector3(), local = new Vector3();
  const normal = new Vector3(), bestNormal = new Vector3(), candidate = new Vector3();
  const cuts = [];

  function sync(rows = [], triggers, reset, edited) {
    const next = new Map();
    owners.clear();
    for (const { id, definition } of rows) {
      const signature = JSON.stringify(definition);
      const old = states.get(id);
      const state = !reset && !wasEdited(edited, id) && old?.signature === signature ? old : {
        id, definition, signature, anchor: { kind: 'entity', id: definition.target },
        velocity: new Vector3().fromArray(definition.velocity ?? zero), offset: new Vector3(),
        last: null, limitedSteps: 0, available: false,
      };
      state.colliders = [];
      owners.set(definition.target, state);
      next.set(id, state);
    }
    for (const trigger of triggers.values()) {
      const { source } = trigger.definition;
      if (source.type !== 'collision') continue;
      const state = next.get(source.motion);
      if (!state) continue;
      if (state !== states.get(source.motion)) trigger.colliders = undefined;
      trigger.colliders ??= spatialTargets(source).map((target, index) => collider(trigger, target, index));
      state.colliders.push(...trigger.colliders);
    }
    states = next;
  }

  function get(id) {
    const state = states.get(id);
    if (!state) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown viewer motion.');
    return state;
  }

  function execute(action, match) {
    const s = get(action.target);
    const v = s.velocity;
    switch (action.type) {
      case 'motion.stop': v.setScalar(0); return;
      case 'motion.reset':
        s.offset.setScalar(0);
        v.fromArray(s.definition.velocity ?? zero);
        s.reset = true;
        return;
      case 'motion.setVelocity':
        candidate.fromArray(action.velocity.ref ? match.relativeVelocity : action.velocity);
        break;
      case 'motion.setDirection': {
        const angle = contactValue(action.angleDegrees, match) * Math.PI / 180;
        const axis = normal.fromArray(action.axis).normalize();
        candidate.fromArray(action.direction).normalize().applyAxisAngle(axis, angle).setLength(v.length());
        break;
      }
      case 'motion.scaleVelocity':
        candidate.copy(v).multiplyScalar(action.factor.ref ? contactValue(action.factor, match) : action.factor);
        break;
      case 'motion.reflect': candidate.copy(v).reflect(normal.fromArray(match.normal)); break;
      case 'motion.slide': candidate.copy(v).projectOnPlane(normal.fromArray(match.normal)); break;
      default: throw new OperationError('INVALID_PARAMETERS', 'Unknown motion action.');
    }
    if (!(candidate.lengthSq() <= 4000000)) throw new OperationError('INVALID_PARAMETERS', 'Motion speed exceeds 2000 m/s.');
    v.copy(candidate);
  }

  function advance(dt, time, fire) {
    let changed = false;
    for (const s of states.values()) {
      const frame = resolve(s.anchor);
      s.available = Boolean(frame);
      if (frame) position.setFromMatrixPosition(frame);
      for (const row of s.colliders) {
        // A pass-through that landed exactly on the frame boundary already
        // reported its entry. Do not report that same zero-time root twice.
        row.hitAt = row.boundaryHit ? 0 : -1;
        row.boundaryHit = false;
        const active = frame && row.trigger.enabled && !row.trigger.consumed;
        sample(row, active && resolve(row.target.anchor), dt);
      }
      if (!frame) continue;
      let elapsed = 0;
      s.reset = false;
      for (let step = 0; elapsed < dt; step++) {
        if (step === 8) {
          s.limitedSteps++;
          break;
        }
        let hit, first = dt - elapsed;
        for (const row of s.colliders) {
          const { trigger, center, velocity, inverse } = row;
          if (!row.available || !trigger.enabled || trigger.consumed || time < trigger.nextTime) continue;
          if (row.hitAt === elapsed) continue;
          local.subVectors(position, center).addScaledVector(velocity, dt - elapsed).applyQuaternion(inverse);
          relative.subVectors(s.velocity, velocity).applyQuaternion(inverse);
          const t = sweepSphere(local, relative, row.half, s.definition.radius + (row.target.radius ?? 0), first, normal, cuts);
          if (t === undefined || (hit && t >= first - epsilon)) continue;
          first = t;
          hit = row;
          bestNormal.copy(normal).applyQuaternion(row.rotation);
        }
        if (s.velocity.lengthSq()) {
          s.offset.addScaledVector(s.velocity, first);
          position.addScaledVector(s.velocity, first);
          changed = true;
        }
        if (!hit) break;
        elapsed += first;
        const point = local.copy(position).addScaledVector(bestNormal, -s.definition.radius);
        const match = {
          index: hit.index, anchor: hit.target.anchor, event: 'collision', timeOfImpact: elapsed,
          position: point.toArray(), normalizedContact: normalizedContact(hit, point, dt - elapsed),
          normal: bestNormal.toArray(), relativeVelocity: relative.subVectors(s.velocity, hit.velocity).toArray(),
        };
        s.last = { ...match, trigger: hit.trigger.id };
        fire(hit.trigger, time, match);
        changed = true;
        if (s.reset) break;
        // Permit pass-through without re-firing at the same surface. A later
        // bounce can bring this collider back into play within this step.
        hit.hitAt = elapsed;
        hit.boundaryHit = dt - elapsed <= epsilon && relative.subVectors(s.velocity, hit.velocity).dot(bestNormal) < 0;
      }
    }
    return changed;
  }

  function register(registry) {
    registry.registerDefinition(behaviorLiveOperations.inspectMotion, ({ id }) => {
      const s = get(id);
      return { id, source: 'runtime', available: s.available, offset: s.offset.toArray(),
        velocity: s.velocity.toArray(), last: s.last, limitedSteps: s.limitedSteps };
    });
  }
  return { sync, advance, execute, register, owners };
}
