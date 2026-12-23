import * as T from 'three';
import { Crowd, Raw, getNavMeshPositionsAndIndices } from '../vendor/recast-0.44.0/core.mjs';
import { array, xyz, distance, initialize, openSurface, filterFor, check } from './nav-surface.js';
import { OperationError, wasEdited } from './operations.js';
import { navLive } from './nav-schema.js';

const now = () => performance.now();
const up = new T.Vector3(0, 1, 0);
async function download(d, signal) {
  const response = await fetch('/surfaces/' + d.hash, { signal });
  check(response.ok, 'Surface unavailable.');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  check(
    bytes.byteLength === d.bytes && Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === d.hash,
    'Surface checksum mismatch.',
  );
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      check(length <= 32 * 1024 * 1024, 'Surface too large.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const data = JSON.parse(await new Blob(chunks).text());
  check(data.version === 1, 'Unsupported surface payload.');
  return data.profiles;
}

function surface(settings, profile, tiles) {
  const s = openSurface(settings, profile, tiles);
  const crowd = new Crowd(s.mesh, { maxAgents: 64, maxAgentRadius: Math.max(profile.radius, 0.5) });
  const filters = new Map(),
    obstacles = new Map();
  return Object.assign(s, {
    crowd,
    filters,
    obstacles,
    revision: 0,
    elapsed: 0.2,
    dispose() {
      Raw.destroy(crowd.navMeshQuery.defaultFilter.raw);
      crowd.destroy();
      s.destroy();
    },
  });
}

function remove(a) {
  if (a.agent) a.s.crowd.removeAgent(a.agent);
  a.agent = null;
}
function request(a, destination, pursue = false, wander) {
  remove(a);
  Object.assign(a, {
    request: a.request + 1,
    status: 'planning',
    destination,
    pursue,
    wander,
    goal: null,
    link: null,
    points: null,
    reason: null,
    pending: true,
    delay: 0,
    stuck: 0,
  });
}
function move(a, goal) {
  const { s, d } = a;
  const route = s.query({ ...d, start: a.foot, destination: goal });
  if (!route.found) return route.reason;
  const first = route.links[0];
  const end = first ? route.points[first.index] : route.points.at(-1);
  if (a.pursue && !first && a.d.followDistance !== undefined && route.length <= Math.max(.03, a.d.followDistance) + (a.status === 'holding' ? .1 : 0)) {
    remove(a);
    Object.assign(a, { status: 'holding', link: null, points: route.points, goal, end, revision: s.revision, stuck: 0 });
    return;
  }
  const key = JSON.stringify([d.exclude, d.costs]);
  if (!s.filters.has(key)) {
    check(s.filters.size < 16, 'Too many live filter combinations.');
    let slot = 0;
    const taken = new Set(s.filters.values());
    while (taken.has(slot)) slot++;
    filterFor(s.settings, d, s.crowd.getFilter(slot));
    s.filters.set(key, slot);
  }
  const { radius, height } = s.profile;
  a.agent ??= s.crowd.addAgent(xyz(route.points[0]), {
    radius,
    height,
    maxSpeed: d.speed,
    maxAcceleration: d.acceleration ?? 8,
    updateFlags: 31,
    separationWeight: d.separation ?? 2,
    queryFilterType: s.filters.get(key),
    collisionQueryRange: radius * 10,
    pathOptimizationRange: radius * 30,
  });
  filterFor(s.settings, d, s.crowd.navMeshQuery.defaultFilter);
  // Steer to the first takeoff, then release the crowd slot during traversal.
  a.link = first && { kind: s.settings.links.find(l => l.id === first.id).kind, exit: first.exit };
  a.agent.maxSpeed = d.speed;
  if (!a.agent.requestMoveTarget(xyz(end))) return 'targetRejected';
  Object.assign(a, { status: 'moving', points: route.points, goal, end, remainingRoute: route.length, followCheck: .2, revision: s.revision, stuck: 0 });
}

function obstaclePose(body, c, profile) {
  const q = new T.Quaternion(...body.rotation);
  const center = new T.Vector3(...(c.offset ?? [])).applyQuaternion(q).add(new T.Vector3(...body.position));
  q.multiply(new T.Quaternion(...(c.rotation ?? [])));
  const r = c.radius;
  const size = c.size ?? [2 * r, (c.height ?? 0) + (c.shape === 'cylinder' ? 0 : 2 * r), 2 * r];
  const half = new T.Vector3(...size).multiplyScalar(0.5);
  const box = new T.Box3(half.clone().negate(), half).applyMatrix4(new T.Matrix4().makeRotationFromQuaternion(q));
  const ext = box.max;
  ext.x += profile.radius;
  ext.z += profile.radius;
  return { center, ext };
}

export function createNavigation(scene, managed, resolve, physics) {
  const maps = new Map(),
    agents = new Map(),
    owners = new Map(),
    events = [];
  const metrics = { source: 'runtime', frameMs: 0, queryMs: 0, crowdMs: 0, obstacleMs: 0, updates: 0, errors: [] };
  let overlay,
    bodies,
    cursor = 0,
    active = [],
    reset = false,
    edited;
  function hide() {
    if (!overlay) return;
    scene.remove(overlay);
    overlay.geometry.dispose();
    overlay.material.dispose();
    overlay = null;
  }
  async function sync(defs, signal) {
    const rows = defs.navMap ?? [],
      bindings = defs.navigation ?? [];
    if (!rows.length && !maps.size && !agents.size && !bindings.length) {
      edited = undefined;
      reset = false;
      metrics.errors = [];
      return [];
    }
    bodies = new Map((defs.physics ?? []).map(r => [r.id, r.definition]));
    const prior = [...owners.keys()];
    const resets = new Map();
    const errors = [];
    for (const [id, m] of maps) {
      const next = rows.find(r => r.id === id)?.definition;
      if (!reset && next?.hash === m.d.hash && next.generation === m.d.generation) continue;
      hide();
      for (const a of agents.values()) if (a.d.mapId === id) remove(a);
      // A render tick can run during the next generation's fetch.
      active = active.filter(a => a.d.mapId !== id);
      m.surfaces.forEach(s => s.dispose());
      maps.delete(id);
    }
    for (const { id, definition: d } of rows) {
      if (maps.has(id)) continue;
      const surfaces = [];
      try {
        await initialize();
        const data = await download(d, signal);
        signal?.throwIfAborted();
        d.settings.profiles.forEach((p, i) => surfaces.push(surface(d.settings, p, data[i])));
        maps.set(id, { d, surfaces });
      } catch (e) {
        surfaces.forEach(s => s.dispose());
        errors.push(id + ': ' + e.message);
      }
    }

    for (const [id, a] of agents) {
      const row = bindings.find(r => r.id === id);
      const root = managed.get(a.d.target)?.data;
      if (
        row &&
        !reset &&
        !wasEdited(edited, id) &&
        maps.get(a.d.mapId)?.surfaces.includes(a.s) &&
        a.key === JSON.stringify([row.definition, root?.position, root?.rotation])
      )
        continue;
      if (row)
        resets.set(
          id,
          reset
            ? 'sessionChanged'
            : a.s && !maps.get(a.d.mapId)?.surfaces.includes(a.s)
              ? 'mapChanged'
              : 'bindingChanged',
        );
      remove(a);
      agents.delete(id);
    }
    owners.clear();
    for (const { id, definition: d } of bindings) {
      const root = managed.get(d.target)?.data;
      if (!root) {
        errors.push('Missing navigation target ' + d.target);
        continue;
      }
      const s = maps.get(d.mapId)?.surfaces.find(s => s.profile.id === d.profile);
      if (!agents.has(id)) {
        const foot = [...root.position];
        foot[1] -= d.offset ?? 0;
        const a = {
          id,
          d,
          s,
          foot,
          resetReason: resets.get(id),
          yaw: 2 * Math.atan2(root.rotation[1], root.rotation[3]),
          request: 0,
          key: JSON.stringify([d, root.position, root.rotation]),
          status: 'idle',
          ...(d.locomotion && { gait: { definition: d.locomotion, speed: 0, phase: 0, walkWeight: 0 } }),
        };
        agents.set(id, a);
        if (!s) a.reason = 'surfaceUnavailable';
        else if (d.autoStart) request(a, d.destination, d.pursue);
      }
      owners.set(d.target, agents.get(id));
    }
    metrics.errors = errors
      .concat([...maps.values()].flatMap(m => m.surfaces.map(s => s.failed).filter(Boolean)))
      .slice(0, 32);
    active = bindings.map(r => agents.get(r.id)).filter(Boolean);
    // Reclaim unused native filter slots without changing surviving agent indexes.
    for (const m of maps.values())
      for (const s of m.surfaces) {
        const used = new Set(active.filter(a => a.s === s).map(a => JSON.stringify([a.d.exclude, a.d.costs])));
        for (const key of s.filters.keys()) if (!used.has(key)) s.filters.delete(key);
      }
    reset = false;
    edited = undefined;
    return prior.filter(id => !owners.has(id));
  }
  function finish(a, status, reason) {
    remove(a);
    a.pending = false;
    a.link = null;
    a.status = status;
    a.reason = reason;
    if (status !== 'idle' && status !== 'holding')
      events.push({ id: a.id, match: { event: status, request: a.request, position: [...a.foot] } });
  }
  function sample(anchor) {
    if (Array.isArray(anchor)) return anchor;
    const matrix = resolve(anchor);
    return matrix && new T.Vector3().setFromMatrixPosition(matrix).toArray();
  }
  function updateObstacles(s) {
    if (!s.settings.obstacles?.length) return;
    if (!s.dirty && s.elapsed >= 0.2) {
      s.elapsed = 0;
      for (const { physics: id } of s.settings.obstacles) {
        const d = bodies.get(id);
        const pose = d.body === 'dynamic' ? physics.inspect(id) : null;
        const mesh = managed.get(d.target)?.mesh;
        check(pose || mesh, 'Missing obstacle pose.');
        const { center, ext } = obstaclePose(
          pose ?? {
            position: mesh.getWorldPosition(new T.Vector3()).toArray(),
            rotation: mesh.getWorldQuaternion(new T.Quaternion()).toArray(),
          },
          d.colliders[0],
          s.profile,
        );
        const old = s.obstacles.get(id);
        if (old && center.distanceTo(old.center) < s.settings.resolution / 2 && ext.distanceTo(old.ext) < 0.01)
          continue;
        if (old) check(s.cache.removeObstacle(old.ref).success, 'Obstacle removal failed.');
        const added = s.cache.addBoxObstacle(center, ext, 0);
        check(added.success, 'Obstacle queue full.');
        s.obstacles.set(id, { center, ext, ref: added.obstacle });
        s.dirty = true;
      }
    }
    if (s.dirty) {
      const step = s.cache.update(s.mesh);
      check(step.success, 'Obstacle update failed.');
      metrics.updates++;
      if (step.upToDate) {
        s.dirty = false;
        s.revision++;
      }
    }
  }
  function plan(a) {
    if (a.wander) {
      const r = a.s.query({ ...a.d, start: a.foot, ...a.wander });
      if (!r.found) return finish(a, 'unreachable', r.reason);
      a.destination = r.position;
      a.wander = null;
    }
    const goal = sample(a.destination);
    if (!goal) return finish(a, 'unreachable', 'targetUnavailable');
    if (!a.pursue) a.destination = goal;
    a.delay = a.d.interval ?? 0.4;
    a.pending = false;
    if (!a.force && a.goal && a.revision === a.s.revision && distance(a.goal, goal) < 0.1) return;
    a.force = false;
    const reason = move(a, goal);
    if (reason) finish(a, a.goal ? 'blocked' : 'unreachable', reason);
  }
  function traverse(a, dt) {
    const link = a.link;
    const duration = link.kind === 'portal' ? 0 : Math.max(0.15, distance(link.from, link.exit) / a.d.speed);
    link.elapsed += dt;
    const u = duration === 0 ? 1 : Math.min(1, link.elapsed / duration);
    a.foot = link.from.map((v, i) => v + (link.exit[i] - v) * (i === 1 && link.kind === 'drop' ? u * u : u));
    if (link.kind === 'jump') a.foot[1] += 2 * u * (1 - u);
    if (u === 1) {
      a.status = 'planning';
      a.link = null;
      a.force = a.pending = true;
    }
  }
  function advance(dt) {
    if (!active.length) return false;
    const t = now();
    dt = Math.min(0.1, dt);
    const surfaces = new Set(active.map(a => a.s).filter(Boolean));
    for (const s of surfaces) {
      if (s.failed) continue;
      try {
        s.elapsed += dt;
        updateObstacles(s);
      } catch (e) {
        s.failed = e.message;
        if (metrics.errors.length < 32) metrics.errors.push(e.message);
      }
    }
    const q = now();
    metrics.obstacleMs = q - t;
    let jobs = 0;
    for (let n = 0; n < active.length && jobs < 4; n++) {
      const a = active[cursor++ % active.length];
      if (!a.pending && !['holding', 'moving'].includes(a.status)) continue;
      if (a.s.failed) {
        finish(a, 'blocked', a.s.failed);
        continue;
      }
      if (a.s.dirty) continue;
      a.delay -= dt;
      if (!a.pending && a.s.revision === a.revision && (!a.pursue || a.delay > 0)) continue;
      try {
        plan(a);
      } catch (e) {
        finish(a, 'blocked', e.message);
      }
      jobs++;
    }
    for (const a of active) {
      if (!a.agent || !a.pursue || a.link || a.d.followDistance === undefined) continue;
      const remaining = Math.max(0, a.remainingRoute - a.d.followDistance);
      const speed = Math.min(a.d.speed, Math.max(.1, Math.sqrt(2 * (a.d.acceleration ?? 8) * remaining)));
      if (Math.abs(a.agent.maxSpeed - speed) > .02) a.agent.maxSpeed = speed;
    }
    const c = now();
    metrics.queryMs = c - q;
    for (const s of surfaces)
      if (!s.failed && !s.dirty && dt > 0) {
        s.accumulator = (s.accumulator ?? 0) + dt;
        for (let i = 0; i < 4 && s.accumulator >= 1 / 60; i++) {
          s.crowd.update(1 / 60);
          s.accumulator -= 1 / 60;
        }
        s.accumulator = Math.min(s.accumulator, 1 / 60);
      }
    metrics.crowdMs = now() - c;
    let moved = false;
    for (const a of active) {
      a.travel = 0;
      if (a.status === 'traversing') {
        traverse(a, dt);
        moved = true;
        continue;
      }
      if (!a.agent || a.s.dirty || a.s.failed) continue;
      const foot = array(a.agent.position());
      const dx = foot[0] - a.foot[0],
        dz = foot[2] - a.foot[2];
      const delta = distance(foot, a.foot);
      if (Math.hypot(dx, dz) > 1e-5) {
        const diff = Math.atan2(-dx, -dz) + (a.d.forward === 'positiveZ' ? Math.PI : 0) - a.yaw,
          limit = (((a.d.turnSpeed ?? 360) * Math.PI) / 180) * dt;
        a.yaw += T.MathUtils.clamp(Math.atan2(Math.sin(diff), Math.cos(diff)), -limit, limit);
      }
      a.foot = foot;
      a.travel = Math.hypot(dx, dz);
      // Fade separation near the goal so neighbors can settle at distinct close targets.
      const remaining = distance(foot, a.end);
      if (a.pursue && !a.link && a.d.followDistance !== undefined) {
        a.remainingRoute = Math.max(remaining, a.remainingRoute - delta);
        a.followCheck -= dt;
      }
      a.agent.separationWeight = (a.d.separation ?? 2) * T.MathUtils.clamp((remaining - 0.6) / 1.4, 0, 1);
      moved = true;
      a.stuck = delta < 1e-5 ? a.stuck + dt : 0;
      const followRange = a.pursue && !a.link ? a.d.followDistance : undefined;
      const arrival = a.link ? .12 : Math.max(.03, followRange ?? a.d.arrival ?? .1);
      let reached = remaining <= arrival;
      if (reached && followRange !== undefined) {
        // A nearby target on the other side of a divider must not count as
        // reached. Confirm the remaining walkable route before holding.
        if (a.remainingRoute > arrival && a.followCheck > 0) reached = false;
        else {
          const started = now();
          a.followCheck = .2;
          try {
            const route = a.s.query({ ...a.d, start: foot, destination: a.end });
            if (!route.found) { finish(a, 'blocked', route.reason); continue; }
            a.remainingRoute = route.length;
            reached = route.length <= arrival;
          } catch (error) {
            finish(a, 'blocked', error.message);
            continue;
          } finally {
            metrics.queryMs += now() - started;
          }
        }
      }
      if (reached) {
        if (a.link) {
          remove(a);
          Object.assign(a.link, { from: foot, elapsed: 0 });
          a.status = 'traversing';
          if (a.link.kind === 'portal') traverse(a, 0);
        } else finish(a, a.pursue ? 'holding' : 'arrived');
      } else if (a.stuck > 3) finish(a, 'blocked', 'noProgress');
    }
    for (const a of active) {
      if (!a.gait || !dt) continue;
      const gait = a.gait;
      const before = gait.walkWeight;
      const speed = a.travel / dt;
      // Smooth the fixed-step crowd displacement across render frames.
      gait.speed += (speed - gait.speed) * (1 - Math.exp(-dt / .1));
      if (gait.speed < .005) gait.speed = 0;
      gait.phase = (gait.phase + a.travel / gait.definition.metersPerCycle) % 1;
      const target = T.MathUtils.clamp(gait.speed / Math.min(.4, a.d.speed), 0, 1);
      const duration = gait.definition.blendDuration ?? .25;
      const step = duration ? dt / duration : 1;
      gait.walkWeight += T.MathUtils.clamp(target - gait.walkWeight, -step, step);
      if (gait.walkWeight !== before) moved = true;
    }
    metrics.frameMs = now() - t;
    return moved;
  }
  function lookup(id) {
    const a = agents.get(id);
    if (!a) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation agent.');
    return a;
  }
  function execute(action) {
    const a = lookup(action.target);
    if (action.type === 'navigation.stop') return finish(a, 'idle');
    check(a.s, 'Surface unavailable.');
    switch (action.type) {
      case 'navigation.start':
        return request(a, a.d.destination, a.d.pursue);
      case 'navigation.reset': {
        const root = managed.get(a.d.target).data;
        a.foot = [...root.position];
        if (a.gait) Object.assign(a.gait, { speed: 0, phase: 0, walkWeight: 0 });
        a.foot[1] -= a.d.offset ?? 0;
        a.yaw = 2 * Math.atan2(root.rotation[1], root.rotation[3]);
        return request(a, a.d.destination, a.d.pursue);
      }
      case 'navigation.goTo':
        return request(a, action.position);
      case 'navigation.pursue':
        return request(a, action.anchor, true);
      case 'navigation.wander':
        return request(a, null, false, { seed: action.seed, radius: action.radius });
    }
  }
  function register(registry) {
    registry.registerDefinition(navLive.inspectAgent, ({ id }) => {
      const a = lookup(id);
      return {
        id,
        source: 'runtime',
        status: a.status,
        request: a.request,
        foot: [...a.foot],
        ...(a.gait && { locomotion: { speed: a.gait.speed, phase: a.gait.phase, walkWeight: a.gait.walkWeight } }),
        ...(a.resetReason && { resetReason: a.resetReason }),
        ...(a.goal && { destination: a.goal }),
        ...(a.reason && { reason: a.reason }),
        ...(a.points && { points: a.points }),
      };
    });
    registry.registerDefinition(navLive.navStats, () => ({
      ...metrics,
      agents: agents.size,
      pending: active.filter(a => a.pending).length,
      surfaces: [...maps.values()].reduce((n, m) => n + m.surfaces.length, 0),
      bytes: [...maps.values()].reduce((n, m) => n + m.d.bytes, 0),
    }));
    registry.registerDefinition(navLive.navDebug, ({ enabled, mapId, profile }) => {
      if (!enabled) {
        hide();
        return { enabled, triangles: 0 };
      }
      const s = maps.get(mapId)?.surfaces.find(s => s.profile.id === profile);
      check(s, 'Specify a loaded mapId and profile.');
      const [positions, indices] = getNavMeshPositionsAndIndices(s.mesh);
      const geom = new T.BufferGeometry()
        .setAttribute('position', new T.Float32BufferAttribute(positions, 3))
        .setIndex(indices);
      hide();
      overlay = new T.Mesh(geom, new T.MeshBasicMaterial({ color: 0x26ffb8, wireframe: true, depthTest: false }));
      overlay.renderOrder = 999;
      scene.add(overlay);
      return { enabled, triangles: indices.length / 3 };
    });
  }
  return {
    sync,
    register,
    execute,
    advance,
    failures: () => metrics.errors.length,
    targets: () => owners.keys(),
    owns: id => owners.has(id),
    gait: id => owners.get(id)?.gait,
    teleport(id, position) {
      const a = owners.get(id);
      check(a?.s && !a.s.failed && !a.s.dirty, 'Navigation surface unavailable or updating.');
      const foot = [...position];
      foot[1] -= a.d.offset ?? 0;
      check(a.s.query({ ...a.d, position: foot }).found, 'Teleport outside navigation surface snap range.');
      a.foot = foot;
      if (a.gait) Object.assign(a.gait, { speed: 0, phase: 0, walkWeight: 0 });
      if (a.pending || ['moving', 'traversing', 'holding'].includes(a.status)) {
        request(a, a.destination, a.pursue, a.wander);
      } else {
        finish(a, 'idle');
        a.goal = a.points = null;
      }
    },
    drain() {
      // Planning rotates for fairness. Trigger order follows authored agents.
      if (events.length > 1) {
        const order = new Map(active.map((agent, index) => [agent.id, index]));
        events.sort((a, b) => order.get(a.id) - order.get(b.id));
      }
      return events.splice(0);
    },
    changed(fresh, changes) {
      reset ||= fresh;
      edited = changes?.navigation;
    },
    apply(id, evaluator) {
      const a = owners.get(id);
      if (!a) return;
      evaluator.position.fromArray(a.foot);
      evaluator.position.y += a.d.offset ?? 0;
      evaluator.rotation.setFromAxisAngle(up, a.yaw);
    },
  };
}
