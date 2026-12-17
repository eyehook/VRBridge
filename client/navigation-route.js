import { Matrix4, Vector3 } from 'three';
import { decodeMesh } from './mesh-format.js';
import { tileGrid, checkLimit, queryLimits as budgets, frameLimits } from './navigation-format.js';
import { createNavigationGeometry } from './navigation-geometry.js';
import { crossings } from './navigation-crossing.js';
import { OperationError } from './operations.js';

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const inside = (p, bounds) => p.every((v, i) => v >= bounds.min[i] && v <= bounds.max[i]);
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
function budget(key, n) {
  if (n > budgets[key]) throw new OperationError('NAVIGATION_BUDGET',
    'Navigation ' + key + ' exceeded ' + budgets[key] + '. Reduce snap distance, query bounds or map density.');
}

function connectorGeometry({ rows, meshes, field }) {
  const surfaces = rows.map(({ matrix, ...object }) => ({ object, matrix: new Matrix4().fromArray(matrix) }));
  const terrain = field && { terrainId: 'grid', origin: field.origin };
  const terrainAsset = field && { id: 'grid', manifest: field.manifest };
  let triangles = 0;
  return createNavigationGeometry({ terrain, terrainAsset }, {
    prepared: { surfaces, blockers: [] },
    meshes: new Map(meshes.map(([id, data]) => [id, decodeMesh(decode(data))])),
    terrainBytes: field && decode(field.bytes),
    reserve(count) { checkLimit('triangles', triangles += count); },
  });
}

// Stable ordering by estimate then baked node index. A cheaper entry
// supersedes its predecessor without mutating heap keys.
function frontier() {
  const heap = [];
  const before = (a, b) => a.f < b.f || (a.f === b.f && a.id < b.id);
  return {
    push(item) {
      let i = heap.length;
      while (i) {
        const parent = (i - 1) >> 1;
        if (!before(item, heap[parent])) break;
        heap[i] = heap[parent];
        i = parent;
      }
      heap[i] = item;
    },
    pop() {
      const first = heap[0], last = heap.pop();
      if (heap.length) {
        let i = 0;
        while (2 * i + 1 < heap.length) {
          let child = 2 * i + 1;
          if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child++;
          if (!before(heap[child], last)) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = last;
      }
      return first;
    },
  };
}

export function createRouter(summary, graph) {
  const { width, depth, layers } = graph;
  const { bounds, resolution, mapId, generation } = summary;
  const geometry = connectorGeometry(graph.source);
  const test = crossings(geometry, summary);
  const grid = graph.fine && tileGrid(width, depth, resolution, graph.fine);
  const columns = new Map();
  const points = layers.map(([column, y], id) => {
    if (!columns.has(column)) columns.set(column, []);
    columns.get(column).push(id);
    return [bounds.min[0] + (column % width) * resolution, y,
      bounds.min[2] + Math.floor(column / width) * resolution];
  });
  const range = (axis, lo, hi) => [
    Math.max(0, Math.ceil((lo - bounds.min[axis]) / resolution - 1e-9)),
    Math.min((axis === 0 ? width : depth) - 1, Math.floor((hi - bounds.min[axis]) / resolution + 1e-9)),
  ];

  // Choose each endpoint before exploring the graph. Reachability never
  // influences this choice. The destination connector runs in reverse.
  function* resolve(request, snap, destination) {
    if (!inside(request, bounds)) return { reason: 'outsideBounds' };
    const [x, y, z] = request;
    snap ??= grid ? resolution * grid.step(grid.tile((x - bounds.min[0]) / resolution,
      (z - bounds.min[2]) / resolution)) : resolution;
    const heights = test.heights(x, z).filter(h => Math.abs(h - y) <= snap + 1e-7 &&
      h >= bounds.min[1] - 1e-7 && h <= bounds.max[1] + 1e-7);
    if (!heights.length) return { reason: 'noSupport' };
    heights.sort((a, b) => Math.abs(a - y) - Math.abs(b - y) || a - b);
    const foot = new Vector3(x, heights[0], z);
    const low = [x, Math.min(foot.y, y), z];
    if (!test.valid(foot) || (Math.abs(foot.y - y) > 1e-6 && geometry.horizontalBlocker(low, low,
      { radius: summary.profile.radius, height: Math.abs(foot.y - y) }))) return { reason: 'insufficientClearance' };
    const candidates = [];
    let scans = 0;
    const [left, right] = range(0, x - snap, x + snap);
    const [top, bottom] = range(2, z - snap, z + snap);
    for (let j = top; j <= bottom; j++) for (let i = left; i <= right; i++) {
      if (++scans % frameLimits.endpointScans === 0) yield;
      for (const id of columns.get(j * width + i) ?? []) {
        if (++scans % frameLimits.endpointScans === 0) yield;
        const p = points[id], d = distance(request, p);
        if (d > snap + 1e-7) continue;
        candidates.push({ id, d, p });
        budget('candidates', candidates.length);
      }
    }
    candidates.sort((a, b) => a.d - b.d || a.p[0] - b.p[0] || a.p[2] - b.p[2] || a.p[1] - b.p[1]);
    let attempts = 0;
    for (const { id, p } of candidates) {
      if (attempts && attempts % frameLimits.connectors === 0) yield;
      budget('connectors', ++attempts);
      const node = new Vector3().fromArray(p);
      if (x === p[0] && z === p[2] && Math.abs(node.y - foot.y) > 1e-6) continue;
      const [a, b] = destination ? [node, foot] : [foot, node];
      const bends = a.equals(b) ? [] : test.path(a, b);
      if (bends) return { id, connector: [a.toArray(), ...bends, b.toArray()] };
    }
    return { reason: candidates.length ? 'insufficientClearance' : 'noSupport' };
  }

  // Collapse directed crossings into a tile graph. A tile can contain
  // disconnected floors, so a corridor is a hint, never proof of reachability.
  const owners = grid && layers.map(([c]) => grid.tile(c % width, Math.floor(c / width)));
  const links = new Map();
  if (grid) for (const [id, layer] of layers.entries()) {
    const from = owners[id];
    if (!links.has(from)) links.set(from, new Set());
    for (const [next] of layer[3]) if (owners[next] !== from) links.get(from).add(owners[next]);
  }

  function* search(start, goal, work) {
    if (grid) {
      const first = owners[start], last = owners[goal];
      const parents = new Map([[first, null]]), costs = new Map([[first, 0]]);
      const open = frontier();
      open.push({ id: first, g: 0, f: grid.distance(first, last) });
      for (let item; (item = open.pop());) {
        const { id, g } = item;
        if (costs.get(id) !== g) continue;
        if (id === last) break;
        if (++work.expanded % frameLimits.expansions === 0) yield;
        budget('expansions', work.expanded);
        for (const next of links.get(id)) {
          if (++work.scanned % frameLimits.edgeVisits === 0) yield;
          budget('edges', work.scanned);
          const cost = g + grid.distance(id, next);
          if (cost >= (costs.get(next) ?? Infinity)) continue;
          parents.set(next, id);
          costs.set(next, cost);
          open.push({ id: next, g: cost, f: cost + grid.distance(next, last) });
        }
      }
      if (!parents.has(last)) return null;
      const corridor = new Set();
      for (let i = last; i !== null; i = parents.get(i)) corridor.add(i);
      const route = yield* detailed(start, goal, work, corridor);
      if (route) return route;
    }
    return yield* detailed(start, goal, work);
  }

  function* detailed(start, goal, work, corridor) {
    // Concurrent short routes should allocate in proportion to their search,
    // even when the map contains hundreds of thousands of unrelated nodes.
    const open = frontier(), visited = new Map();
    visited.set(start, { cost: 0 });
    open.push({ id: start, g: 0, f: distance(points[start], points[goal]) });
    for (let item; (item = open.pop());) {
      const { id, g } = item;
      if (visited.get(id).cost !== g) continue;
      if (work.expanded && work.expanded % frameLimits.expansions === 0) yield;
      budget('expansions', ++work.expanded);
      if (id === goal) {
        const steps = [];
        for (let i = goal; i !== start;) {
          const { parent, edge } = visited.get(i);
          steps.push(points[i]);
          budget('waypoints', steps.length + edge.length - 1);
          for (let j = edge.length - 1; j > 0; j--) steps.push(edge[j]);
          i = parent;
        }
        return steps.reverse();
      }
      for (const edge of layers[id][3]) {
        if (work.scanned && work.scanned % frameLimits.edgeVisits === 0) yield;
        budget('edges', ++work.scanned);
        budget('segments', work.segments += edge.length);
        const next = edge[0];
        if (corridor && !corridor.has(owners[next])) continue;
        let tentative = g, p = points[id];
        for (let j = 1; j < edge.length; j++) {
          if (j % frameLimits.bendVisits === 0) yield;
          tentative += distance(p, edge[j]);
          p = edge[j];
        }
        tentative += distance(p, points[next]);
        if (tentative >= (visited.get(next)?.cost ?? Infinity)) continue;
        visited.set(next, { cost: tentative, parent: id, edge });
        open.push({ id: next, g: tentative, f: tentative + distance(points[next], points[goal]) });
      }
    }
    return null;
  }

  function* reachable(start, work) {
    const visited = new Set();
    if (start !== undefined) visited.add(start);
    for (const id of visited) {
      if (work.expanded && work.expanded % frameLimits.expansions === 0) yield;
      budget('expansions', ++work.expanded);
      for (const [next] of layers[id][3]) {
        if (work.scanned && work.scanned % frameLimits.edgeVisits === 0) yield;
        budget('edges', ++work.scanned);
        visited.add(next);
      }
    }
    return visited;
  }

  function inspect(region, start, chooseFirst = true) {
    const { min, max } = region;
    if (min.some((v, i) => v >= max[i])) throw new OperationError('INVALID_PARAMETERS', 'Supply increasing diagnostic XYZ bounds.');
    const [left, right] = range(0, min[0], max[0]), [top, bottom] = range(2, min[2], max[2]);
    let scanned = 0;
    const selected = new Set(), blocked = [], links = [];
    for (let z = top; z <= bottom; z++) for (let x = left; x <= right; x++) {
      if (grid && !grid.columns.has(z * width + x)) continue;
      budget('columns', ++scanned);
      const ids = columns.get(z * width + x) ?? [];
      for (const id of ids) if (inside(points[id], region)) {
        selected.add(id);
        budget('layers', selected.size);
      }
      const px = bounds.min[0] + x * resolution, pz = bounds.min[2] + z * resolution;
      for (const y of test.heights(px, pz)) {
        if (y < min[1] || y > max[1] || y < bounds.min[1] || y > bounds.max[1]) continue;
        if (!ids.some(id => points[id][1] === y)) blocked.push([px, y, pz]);
        budget('layers', selected.size + blocked.length);
      }
    }
    const origin = chooseFirst ? selected.values().next().value : start;
    let seen = selected;
    if (origin === undefined || summary.regionCount !== 1) {
      const task = reachable(origin, { expanded: 0, scanned: 0 });
      let reachability;
      do { reachability = task.next(); } while (!reachability.done);
      seen = reachability.value;
    }
    const samples = [];
    for (const id of selected) {
      const [column, , regionId, edges] = layers[id];
      samples.push({ position: points[id], region: regionId, reachable: seen.has(id) });
      const adjacent = grid ? grid.neighbors(column) : new Set();
      if (!grid) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dz) || column % width + dx < left || column % width + dx > right) continue;
        adjacent.add(column + dz * width + dx);
      }
      for (const neighbor of adjacent) {
        for (const j of columns.get(neighbor) ?? []) {
          if (!selected.has(j)) continue;
          links.push({ from: points[id], to: points[j], allowed: edges.some(([next]) => next === j) });
          budget('crossings', links.length);
        }
      }
    }
    return { bounds: region, layers: samples, crossings: links, blocked };
  }

  function* nearestReachable(start, target, work) {
    const reachableIds = summary.regionCount === 1 ? points.keys() : yield* reachable(start, work);
    let nearest;
    let bestDistance = Infinity;
    let scanned = 0;
    for (const id of reachableIds) {
      if (++scanned % frameLimits.endpointScans === 0) yield;
      const p = points[id];
      const d = (p[0] - target[0]) ** 2 + (p[1] - target[1]) ** 2 + (p[2] - target[2]) ** 2;
      if (d > bestDistance) continue;
      if (nearest && d === bestDistance) {
        const best = nearest.p;
        const order = p[0] - best[0] || p[2] - best[2] || p[1] - best[1];
        if (order >= 0) continue;
      }
      nearest = { id, p };
      bestDistance = d;
    }
    return nearest;
  }

  function* smooth(waypoints) {
    const result = [waypoints[0]];
    const from = new Vector3(), to = new Vector3();
    const last = waypoints.length - 1;
    const forwardBudget = 48;
    const finishBudget = 16;
    let attempts = 0;

    function straight(start, end) {
      try {
        return test.path(from.fromArray(waypoints[start]), to.fromArray(waypoints[end]))?.length === 0;
      } catch (error) {
        if (error.code !== 'NAVIGATION_LIMIT') throw error;
        // Keep the validated grid route across spans too large to sample.
        return false;
      }
    }

    let anchor = 0;
    while (anchor < last && attempts < forwardBudget) {
      let next = last;
      let shortcut = false;
      while (next > anchor + 1 && attempts < forwardBudget) {
        if (attempts && attempts % frameLimits.connectors === 0) yield;
        attempts++;
        shortcut = straight(anchor, next);
        if (shortcut) break;
        next--;
      }
      if (!shortcut && next > anchor + 1) break;
      result.push(waypoints[next]);
      anchor = next;
    }

    let finish = last - 1;
    for (let i = 0; i < finishBudget && last - 2 - i >= anchor; i++) {
      const candidate = last - 2 - i;
      if (attempts && attempts % frameLimits.connectors === 0) yield;
      attempts++;
      if (straight(candidate, last)) finish = candidate;
    }
    result.push(...waypoints.slice(anchor + 1, finish + 1));
    if (anchor < last) result.push(waypoints[last]);
    return result;
  }

  function* plan({ start, destination, snapDistance, diagnostics, destinationFallback, smoothPath }) {
    const a = yield* resolve(start, snapDistance, false);
    let b = yield* resolve(destination, snapDistance, true);
    const result = { mapId, generation, start, destination, found: false };
    if (!a.reason) result.resolvedStart = points[a.id];
    if (diagnostics) result.diagnostics = inspect(diagnostics, a.id, false);
    if (a.reason) {
      if (!b.reason) result.resolvedDestination = points[b.id];
      return { ...result, reason: a.reason };
    }
    const work = { expanded: 0, scanned: 0, segments: 0 };
    let steps = b.reason ? null : yield* search(a.id, b.id, work);
    const reason = b.reason ?? 'noRoute';
    if (!steps && destinationFallback === 'nearestReachable') {
      const nearest = yield* nearestReachable(a.id, destination, work);
      if (nearest) {
        steps = yield* search(a.id, nearest.id, work);
        b = { id: nearest.id, connector: [nearest.p] };
        result.fallbackDestination = nearest.p;
      }
    }
    if (!b.reason) result.resolvedDestination = points[b.id];
    if (!steps) return { ...result, reason };
    if (distance(a.connector[0], b.connector.at(-1)) === 0 && a.id === b.id) {
      return { ...result, found: true, waypoints: [a.connector[0]], length: 0 };
    }
    let waypoints = [];
    for (const p of [...a.connector, ...steps, ...b.connector]) {
      const delta = waypoints.length ? distance(waypoints.at(-1), p) : 0;
      if (waypoints.length && !delta) continue;
      waypoints.push(p);
      budget('waypoints', waypoints.length);
    }
    if (smoothPath && waypoints.length > 2) waypoints = yield* smooth(waypoints);
    const length = waypoints.slice(1).reduce((sum, p, i) => sum + distance(waypoints[i], p), 0);
    return { ...result, found: true, waypoints, length };
  }
  // Server queries and debug requests drain the same iterator synchronously.
  function find(params) {
    const task = plan(params);
    let result;
    do { result = task.next(); } while (!result.done);
    return result.value;
  }
  return { find, inspect, plan };
}
