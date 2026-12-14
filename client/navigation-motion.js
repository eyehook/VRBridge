import { Quaternion, Vector3 } from 'three';
import { OperationError } from './operations.js';

const up = new Vector3(0, 1, 0);
const origin = [0, 0, 0];
const active = b => b.status === 'moving' || b.status === 'planning';

function binding(row, group, previous) {
  const rotation = new Quaternion().fromArray(group.rotation);
  const offset = new Vector3().fromArray(row.definition.pivotOffset ?? origin);
  const pivot = new Vector3().fromArray(group.position);
  return {
    row, rotation, pivot, offset, foot: pivot.clone().sub(offset.clone().applyQuaternion(rotation)),
    destination: row.definition.destination, status: 'idle', requestId: previous?.requestId ?? 0,
    traveled: 0, remaining: 0, generation: 0, startup: row.definition.autoStart,
    resetReason: previous ? 'bindingReplaced' : undefined,
  };
}

function terminal(b, status, reason) {
  b.task = undefined;
  b.status = status;
  b.reason = reason;
  b.lastTerminal = { requestId: b.requestId, event: status, position: b.foot.toArray() };
}

function cancel(b) {
  b.startup = false;
  b.status = 'idle';
  b.reason = b.route = b.task = b.sampled = undefined;
  b.traveled = b.remaining = 0;
}

function move(b, dt) {
  const { speed, arrivalRadius, faceRoute } = b.row.definition;
  const { waypoints, length } = b.route;
  let advance = Math.min(speed * dt, Math.max(0, b.remaining - arrivalRadius));
  while (advance > 0 && b.index < waypoints.length) {
    const target = waypoints[b.index];
    const x = target[0] - b.foot.x, y = target[1] - b.foot.y, z = target[2] - b.foot.z;
    const distance = Math.hypot(x, y, z);
    if (faceRoute && Math.hypot(x, z) > 1e-10) b.rotation.setFromAxisAngle(up, Math.atan2(-x, -z));
    const step = Math.min(distance, advance);
    if (step === distance) {
      b.foot.fromArray(target);
      b.index++;
    } else {
      const t = step / distance;
      b.foot.set(b.foot.x + x * t, b.foot.y + y * t, b.foot.z + z * t);
    }
    b.traveled += step;
    advance -= step;
  }
  b.pivot.copy(b.offset).applyQuaternion(b.rotation).add(b.foot);
  b.remaining = Math.max(0, length - b.traveled);
  if (b.index === waypoints.length || b.remaining <= arrivalRadius + 1e-9) terminal(b, 'arrived');
}

export function createNavigationMotion(cache, entity, anchor) {
  let bindings = new Map(), groups = new Map(), cursor = 0;
  const maps = new Map(), pending = [];

  function get(id) {
    const b = bindings.get(id);
    if (!b) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation binding ' + id);
    return b;
  }

  async function sync(rows, snapshot) {
    const next = new Map(), targets = new Map(), used = new Set(), loads = [];
    for (const row of rows) {
      const { groupId, mapId } = row.definition;
      const previous = bindings.get(row.id);
      const group = entity(groupId);
      if (!group) throw new OperationError('OBJECT_NOT_FOUND', 'Missing navigation group ' + groupId);
      const retain = previous && previous.row.revision === row.revision &&
        JSON.stringify(previous.row.definition) === JSON.stringify(row.definition);
      const b = retain ? previous : binding(row, group, previous);
      next.set(row.id, b);
      targets.set(groupId, b);
      const summary = snapshot.navigationMaps?.find(m => m.mapId === mapId);
      const asset = snapshot.navigationAssets?.find(m => m.mapId === mapId);
      const old = maps.get(mapId);
      if (active(b) && (!summary?.fresh || b.generation !== summary.generation)) {
        terminal(b, 'blocked', summary?.fresh ? 'mapReplaced' : 'mapStale');
      }
      if (!b.generation) b.generation = summary?.generation ?? 0;
      if (!summary?.fresh || !asset || used.has(mapId)) continue;
      used.add(mapId);
      if (old?.generation === summary.generation && old.checksum === asset.checksum && !old.error) continue;
      if (old) cache.release(old.handle);
      const handle = cache.acquire(summary, asset);
      const entry = { handle, generation: summary.generation, checksum: asset.checksum };
      maps.set(mapId, entry);
      loads.push(handle.ready.then(router => { entry.router = router; }, () => { entry.error = true; }));
    }
    for (const [id, map] of maps) if (!used.has(id)) {
      cache.release(map.handle);
      maps.delete(id);
    }
    bindings = next;
    groups = targets;
    await Promise.all(loads);
    for (const b of next.values()) {
      const id = b.row.definition.mapId;
      b.unavailable = !snapshot.navigationMaps?.find(m => m.mapId === id)?.fresh
        ? 'mapStale' : !maps.get(id)?.router ? 'mapUnavailable' : undefined;
      if (b.startup && b.unavailable) {
        b.startup = false;
        b.reason = b.unavailable;
      }
    }
  }

  function request(b, destination) {
    const map = maps.get(b.row.definition.mapId);
    if (b.unavailable === 'mapStale') throw new OperationError('NAVIGATION_STALE', 'Rebake the navigation map first.');
    if (!map?.router) throw new OperationError('NAVIGATION_UNAVAILABLE', 'Navigation map unavailable in viewer.');
    cancel(b);
    b.requestId++;
    b.generation = map.generation;
    b.destination = destination;
    b.sampled = Array.isArray(destination) ? destination : sample(destination);
    b.status = 'planning';
    if (b.sampled) b.task = map.router.plan({ start: b.foot.toArray(), destination: b.sampled,
      snapDistance: b.row.definition.snapDistance });
  }

  function sample(destination) {
    const matrix = anchor(destination);
    return matrix && new Vector3().setFromMatrixPosition(matrix).toArray();
  }

  function plan(b) {
    if (!b.task) return terminal(b, 'unreachable', 'destinationUnavailable');
    try {
      const result = b.task.next();
      if (!result.done) return;
      b.task = undefined;
      b.route = result.value;
      if (!b.route.found) return terminal(b, 'unreachable', b.route.reason);
      b.index = 1;
      b.foot.fromArray(b.route.waypoints[0]);
      b.remaining = b.route.length;
      b.status = 'moving';
    } catch (error) {
      terminal(b, 'unreachable', error.code ?? 'planningFailed');
    }
  }

  function advance(dt) {
    if (!bindings.size) return;
    // Sample all startup targets before any of the groups moves.
    for (const b of bindings.values()) {
      if (!b.startup || !maps.get(b.row.definition.mapId)?.router) continue;
      request(b, b.destination);
    }
    pending.length = 0;
    for (const b of bindings.values()) if (b.status === 'planning') pending.push(b);
    const count = Math.min(8, pending.length);
    for (let i = 0; i < count; i++) plan(pending[(cursor + i) % pending.length]);
    cursor = pending.length ? (cursor + count) % pending.length : 0;
    pending.length = 0;
    for (const b of bindings.values()) if (b.status === 'moving') move(b, Math.min(dt, 0.1));
  }

  function inspect({ id, includeWaypoints }) {
    const b = get(id);
    const { mapId, groupId } = b.row.definition;
    return { source: 'runtime', id, groupId, mapId, generation: b.generation, status: b.status,
      requestId: b.requestId, destination: b.destination, foot: b.foot.toArray(), pivot: b.pivot.toArray(),
      traveled: b.traveled, remaining: b.remaining,
      ...(b.sampled && { sampledDestination: b.sampled }),
      ...(b.route?.resolvedStart && { resolvedStart: b.route.resolvedStart }),
      ...(b.route?.resolvedDestination && { resolvedDestination: b.route.resolvedDestination }),
      ...(includeWaypoints && b.route?.waypoints && { waypoints: b.route.waypoints }),
      ...(b.lastTerminal && { lastTerminal: b.lastTerminal }),
      ...(b.resetReason && { resetReason: b.resetReason }),
      ...((b.reason || b.unavailable) && { reason: b.reason ?? b.unavailable }) };
  }

  return {
    sync, advance, inspect,
    targets: () => groups.keys(),
    owns: id => groups.has(id),
    apply(id, evaluator) {
      const b = groups.get(id);
      if (b) {
        evaluator.position.copy(b.pivot);
        evaluator.rotation.copy(b.rotation);
      }
    },
    execute(action) {
      const b = get(action.target);
      if (action.type === 'navigation.stop') cancel(b);
      else request(b, action.destination);
    },
  };
}
