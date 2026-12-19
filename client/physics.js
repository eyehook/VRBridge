import { Vector3, Quaternion } from 'three';
import R from '../vendor/rapier3d-compat-0.21.0/rapier.mjs';
import { resolvePosition } from './position.js';
import { OperationError } from './operations.js';
import { isPhysicsTransition } from './behavior-schema.js';

await R.init();
const dt = 1 / 60;
const vector = a => new Vector3().fromArray(a);
const zero = [0, 0, 0];
const attached = s => s.d.body === 'releasable' && !s.released;
const simulated = s => s.d.body === 'dynamic' || s.released;
const now = () => performance.now();

function shape(c) {
  const C = R.ColliderDesc;
  switch (c.shape) {
    case 'box': return C.cuboid(...c.size.map(n => n / 2));
    case 'sphere': return C.ball(c.radius);
    case 'capsule': return C.capsule(c.height / 2, c.radius);
    case 'cylinder': return C.cylinder(c.height / 2, c.radius);
    case 'convex': return C.convexHull(Float32Array.from(c.vertices.flat()));
    case 'trimesh': return C.trimesh(Float32Array.from(c.vertices.flat()), Uint32Array.from(c.triangles.flat()));
  }
}

export function createPhysics(managed, restore, resolve) {
  const states = new Map(), owners = new Map(), handles = new Map();
  const p = new Vector3(), q = new Quaternion(), parentRotation = new Quaternion();
  let world, queue, elapsed = 0;
  const events = [];
  function collect(a, b, started) {
    const first = states.get(handles.get(a)), second = states.get(handles.get(b));
    if (first && second && !attached(first) && !attached(second)) {
      events.push({ first, second, event: started ? 'start' : 'end', generations: [first.generation, second.generation] });
    }
  }
  const metrics = { stepMs: 0, eventMs: 0, spawnMs: 0, removalMs: 0, frameMs: 0, droppedSteps: 0, steps: 0 };

  function spawn(id, d, mesh, key) {
    const start = now();
    const origin = mesh.getWorldPosition(new Vector3());
    const rotation = mesh.getWorldQuaternion(new Quaternion());
    const desc = d.body === 'fixed' ? R.RigidBodyDesc.fixed() :
      d.body === 'kinematic' ? R.RigidBodyDesc.kinematicPositionBased() : R.RigidBodyDesc.dynamic();
    desc.setTranslation(...origin.toArray()).setRotation(rotation)
      .setGravityScale(d.gravityScale ?? 1).setLinearDamping(d.linearDamping ?? 0)
      .setAngularDamping(d.angularDamping ?? 0).setCcdEnabled(d.ccd ?? false)
      .setCanSleep(d.canSleep ?? true).setSleeping(d.sleeping ?? false)
      .setLinvel(...(d.velocity ?? zero)).setAngvel(vector(d.angularVelocity ?? zero));
    const shapes = d.colliders.map(c => {
      const collider = shape(c);
      if (!collider) throw new OperationError('INVALID_PARAMETERS', 'Cannot construct collider for ' + id);
      return collider.setTranslation(...(c.offset ?? zero))
        .setRotation(new Quaternion().fromArray(c.rotation ?? [0,0,0,1]))
        .setSensor(c.sensor ?? false).setFriction(c.friction ?? 0.5).setRestitution(c.restitution ?? 0)
        .setCollisionGroups((((c.membership ?? 65535) << 16) | (c.filter ?? 65535)) >>> 0)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS).setMass((d.mass ?? 1) / d.colliders.length);
    });
    const body = world.createRigidBody(desc);
    for (const collider of shapes) handles.set(world.createCollider(collider, body).handle, id);
    if (d.body === 'releasable') body.setEnabled(false);
    if (d.sleeping) body.sleep();
    const s = { id, d, mesh, key, body, origin, rotation, released: false, generation: 0, previous: origin.clone(), last: rotation.clone(),
      current: origin.clone(), orientation: rotation.clone() };
    states.set(id, s);
    owners.set(d.target, s);
    metrics.spawnMs += now() - start;
  }

  function sync(rows = [], settings, reset) {
    if (!rows.length && !world) return;
    const gravity = vector(settings?.[0]?.definition.gravity ?? [0,-9.81,0]);
    if (!world) {
      world = new R.World(gravity);
      world.timestep = dt;
      queue = new R.EventQueue(true);
    }
    if (!world.gravity.equals(gravity)) {
      world.gravity = gravity;
      world.forEachRigidBody(b => { if (b.isDynamic()) b.wakeUp(); });
    }
    const pending = new Map();
    for (const { id, definition: d } of rows) {
      const entry = managed.get(d.target);
      if (!entry) continue;
      const transforms = [];
      for (let data = entry.data; data; data = managed.get(data.parent?.id)?.data) {
        transforms.push(data.parent, data.position, data.rotation, data.scale, data.pivot);
      }
      pending.set(id, { d, mesh: entry.mesh, key: JSON.stringify([d, transforms]) });
    }
    for (const [id, s] of states) {
      const next = pending.get(id);
      if (!reset && next?.key === s.key) {
        s.mesh = next.mesh;
        if (simulated(s)) display(s, elapsed / dt);
        pending.delete(id);
        continue;
      }
      const start = now();
      for (let i = 0; i < s.body.numColliders(); i++) handles.delete(s.body.collider(i).handle);
      world.removeRigidBody(s.body);
      states.delete(id);
      owners.delete(s.d.target);
      if (simulated(s)) restore(s.d.target);
      metrics.removalMs += now() - start;
    }
    for (const [id, { d, mesh, key }] of pending) spawn(id, d, mesh, key);
    if (reset) elapsed = 0;
    if (!states.size) {
      queue.free();
      world.free();
      world = queue = undefined;
      elapsed = 0;
    }
  }

  function display(s, alpha) {
    const { mesh } = s;
    mesh.position.lerpVectors(s.previous, s.current, alpha);
    mesh.quaternion.slerpQuaternions(s.last, s.orientation, alpha);
    if (mesh.parent) {
      mesh.parent.worldToLocal(mesh.position);
      mesh.quaternion.premultiply(mesh.parent.getWorldQuaternion(parentRotation).invert());
    }
    if (s.released) {
      mesh.scale.copy(s.releaseScale);
      if (mesh.parent) mesh.scale.divide(mesh.parent.getWorldScale(p));
    }
  }

  function sample(s, snap) {
    s.body.translation(s.current);
    s.body.rotation(s.orientation);
    if (snap) {
      s.previous.copy(s.current);
      s.last.copy(s.orientation);
    }
    s.resting = s.body.isSleeping();
  }

  function advance(seconds, dispatch) {
    if (!world) return;
    metrics.frameMs = seconds * 1000;
    elapsed += seconds;
    const due = Math.floor(elapsed / dt);
    elapsed -= due * dt;
    metrics.steps = Math.min(5, due);
    metrics.droppedSteps += due - metrics.steps;
    metrics.stepMs = metrics.eventMs = 0;
    events.length = 0;
    for (let i = 0; i < metrics.steps; i++) {
      const start = now();
      for (const s of states.values()) {
        if (s.d.body === 'kinematic') {
          s.body.setNextKinematicTranslation(s.mesh.getWorldPosition(p));
          s.body.setNextKinematicRotation(s.mesh.getWorldQuaternion(q));
        } else if (simulated(s) && !s.resting) {
          s.previous.copy(s.current);
          s.last.copy(s.orientation);
        }
      }
      world.step(queue);
      for (const s of states.values()) {
        if (!simulated(s) || (s.resting && s.body.isSleeping())) continue;
        sample(s, s.body.isSleeping());
        if (s.force) {
          s.body.resetForces(false);
          s.force = false;
        }
        if (s.resting) display(s, 1);
      }
      metrics.stepMs += now() - start;
      const drain = now();
      queue.drainCollisionEvents(collect);
      metrics.eventMs += now() - drain;
    }
    for (const s of states.values()) if (simulated(s) && (!s.resting || s.released)) display(s, elapsed / dt);
    const start = now();
    // Run user actions only after stepping and draining, since they can retire bodies.
    for (const { first, second, event, generations } of events) {
      if (states.get(first.id) === first && states.get(second.id) === second &&
          first.generation === generations[0] && second.generation === generations[1]) dispatch(first.id, second.id, event);
    }
    metrics.eventMs += now() - start;
  }

  function get(id) {
    const s = states.get(id);
    if (!s) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown viewer physics ID.');
    return s;
  }

  function transition(action) {
    const selected = action.targets.map(get);
    if (new Set(selected).size !== selected.length || selected.some(s => s.d.body !== 'releasable')) {
      throw new OperationError('INVALID_PARAMETERS', 'Use distinct releasable physics IDs.');
    }
    if (action.type === 'physics.release') {
      // Resolve every current pose before enabling any body. Repeated releases are harmless.
      const poses = selected.filter(attached).map(s => {
        if (!resolve({ ref: 'entity', id: s.d.target })) {
          throw new OperationError('TRACKING_UNAVAILABLE', 'Cannot resolve the pose of ' + s.d.target + '.');
        }
        return { s, position: s.mesh.getWorldPosition(new Vector3()), rotation: s.mesh.getWorldQuaternion(new Quaternion()),
          scale: s.mesh.getWorldScale(new Vector3()) };
      });
      for (const { s, position, rotation, scale } of poses) {
        const { body, d } = s;
        body.setTranslation(position, false);
        body.setRotation(rotation, false);
        body.resetForces(false);
        body.resetTorques(false);
        body.setLinvel(vector(d.velocity ?? zero), false);
        body.setAngvel(vector(d.angularVelocity ?? zero), false);
        s.force = false;
        s.origin.copy(position);
        s.rotation.copy(rotation);
        s.releaseScale = scale;
        body.setEnabled(true);
        if (d.sleeping) body.sleep();
        else body.wakeUp();
        s.released = true;
        s.generation++;
        sample(s, true);
        display(s, 1);
      }
      if (poses.length) world.propagateModifiedBodyPositionsToColliders();
    } else {
      for (const s of selected) {
        if (!s.released) continue;
        s.body.setEnabled(false);
        s.released = false;
        s.generation++;
        restore(s.d.target);
      }
    }
  }

  function execute(action) {
    if (isPhysicsTransition(action.type)) return transition(action);
    const s = get(action.target), b = s.body;
    if (!simulated(s)) throw new OperationError('INVALID_PARAMETERS', 'Use a dynamic body.');
    const v = action.vector && vector(action.vector);
    switch (action.type) {
      case 'physics.applyImpulse': b.applyImpulse(v, true); break;
      case 'physics.applyForce': b.addForce(v, true); s.force = true; break;
      case 'physics.setVelocity': b.setLinvel(v, true); break;
      case 'physics.setAngularVelocity': b.setAngvel(v, true); break;
      case 'physics.teleport':
        b.setTranslation(vector(action.position), true);
        if (action.rotation) b.setRotation(q.fromArray(action.rotation), true);
        break;
      case 'physics.reset':
        b.resetForces(true);
        b.setTranslation(s.origin, true);
        b.setRotation(s.rotation, true);
        b.setLinvel(vector(s.d.velocity ?? zero), true);
        b.setAngvel(vector(s.d.angularVelocity ?? zero), true);
        if (s.d.sleeping) b.sleep();
        break;
      case 'physics.sleep': b.resetForces(false); s.force = false; b.sleep(); break;
      case 'physics.wake': b.wakeUp(); break;
    }
    if (action.type === 'physics.teleport' || action.type === 'physics.reset')
      world.propagateModifiedBodyPositionsToColliders();
    sample(s, true);
    display(s, 1);
  }

  function teleport(id, position) {
    const s = owners.get(id);
    if (!s || !simulated(s)) throw new OperationError('OBJECT_NOT_FOUND', 'Dynamic body unavailable.');
    // Rapier places the geometry origin. The entity contract places its pivot.
    const pivot = managed.get(id).data.pivot ?? zero;
    const offset = vector(pivot).multiply(s.mesh.getWorldScale(new Vector3())).applyQuaternion(s.body.rotation());
    const origin = vector(position).sub(offset);
    s.body.resetForces(true);
    s.force = false;
    s.body.setLinvel(vector(zero), true);
    s.body.setAngvel(vector(zero), true);
    execute({ type: 'physics.teleport', target: s.id, position: origin.toArray() });
  }

  function inspect(id) {
    const s = get(id), { body } = s;
    if (attached(s)) {
      resolve({ ref: 'entity', id: s.d.target });
      return { id, mode: 'attached', position: s.mesh.getWorldPosition(p).toArray(), rotation: s.mesh.getWorldQuaternion(q).toArray(),
        velocity: [...zero], angularVelocity: [...zero], sleeping: false };
    }
    const { x,y,z,w } = body.rotation();
    return { id, position: p.copy(body.translation()).toArray(), rotation: [x,y,z,w],
      velocity: p.copy(body.linvel()).toArray(), angularVelocity: p.copy(body.angvel()).toArray(), sleeping: body.isSleeping(),
      ...(s.released && { mode: 'released' }) };
  }

  function stats() {
    let active = 0, sleeping = 0;
    for (const s of states.values()) if (simulated(s)) s.body.isSleeping() ? sleeping++ : active++;
    return { ...metrics, heapBytes: performance.memory?.usedJSHeapSize ?? null, active, sleeping, bodies: states.size, colliders: handles.size };
  }

  function compareHits(a, b) {
    return (
      a.distance - b.distance || (a.physics < b.physics ? -1 : a.physics > b.physics ? 1 : a.collider - b.collider)
    );
  }

  // Direct collider tests also work before the first broad-phase update.
  function cast(params, all = false, visibility = false) {
    const { from, to, mask = 65535, sensors, exclude = [], maxHits = 64, rotation = [0, 0, 0, 1] } = params;
    const start = vector(resolvePosition(from, resolve, { field: 'from' }));
    const direction = vector(resolvePosition(to, resolve, { field: 'to' })).sub(start);
    const length = direction.length();
    if (!length || Math.abs(Math.hypot(...rotation) - 1) > 1e-5)
      throw new OperationError('INVALID_PARAMETERS', 'Use distinct endpoints and a unit quaternion.');
    direction.normalize();
    const ray = new R.Ray(start, direction);
    const spec = params.shape;
    const sweep = spec && shape({ ...spec, shape: spec.type, size: spec.dimensions }).shape;
    const orientation = sweep && new Quaternion().fromArray(rotation);
    const stationary = sweep && vector(zero);
    const hits = [];
    let nearest = null;
    for (const s of states.values()) {
      const { id, d, body } = s;
      if (attached(s) || exclude.includes(id) || (visibility && (from.id === d.target || to.id === d.target))) continue;
      for (const [collider, def] of d.colliders.entries()) {
        if ((!sensors && def.sensor) || !(mask & (def.membership ?? 65535))) continue;
        const c = body.collider(collider);
        const contact = sweep
          ? c.castShape(stationary, sweep, start, orientation, direction, 0, length, true)
          : c.castRayAndGetNormal(ray, length, true);
        if (!contact) continue;
        if (visibility) return false;
        const distance = sweep ? contact.time_of_impact : contact.timeOfImpact;
        const hit = { physics: id, target: d.target, collider, distance };
        if (!all && nearest && compareHits(hit, nearest) >= 0) continue;
        const normal = new Vector3().copy(sweep ? contact.normal1 : contact.normal);
        if (sweep) normal.applyQuaternion(c.rotation());
        hit.position = start.clone().addScaledVector(direction, distance).toArray();
        if (distance > 0 && normal.lengthSq()) hit.normal = normal.normalize().toArray();
        if (all) hits.push(hit);
        else nearest = hit;
      }
    }
    if (visibility) return true;
    if (!all) return { source: 'runtime', hit: nearest };
    hits.sort(compareHits);
    return { source: 'runtime', hits: hits.slice(0, maxHits), truncated: hits.length > maxHits };
  }

  function sight(source) {
    try {
      return cast(source, false, true);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      return null;
    }
  }

  return { sync, execute, teleport, advance, inspect, stats, cast, sight,
    owns: id => owners.has(id) && simulated(owners.get(id)),
    refresh(id) {
      const s = owners.get(id);
      if (s?.released) display(s, elapsed / dt);
    },
  };
}
