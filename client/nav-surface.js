import * as R from '../vendor/recast-0.44.0/core.mjs';
import { OperationError } from './operations.js';

let ready;
export const initialize = () => (ready ??= R.init());
export const xyz = ([x, y, z]) => ({ x, y, z });
export const array = ({ x, y, z }) => [x, y, z];
export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const cells = 48,
  vertical = 0.05;
export function check(ok, message) {
  if (!ok) throw new OperationError('INVALID_PARAMETERS', message);
}
export function grid(settings, profile) {
  const {
    bounds: { min, max },
    resolution: cs,
  } = settings;
  const size = cells * cs,
    radius = Math.ceil(profile.radius / cs);
  const width = Math.ceil((max[0] - min[0]) / size),
    depth = Math.ceil((max[2] - min[2]) / size);
  check(
    min.every((v, i) => v < max[i]) &&
      max[1] - min[1] <= 500 &&
      radius <= 16 &&
      profile.height <= 10 &&
      profile.height >= 0.15 &&
      width * depth <= 1024,
    'Check bounds, radius, height and tile count.',
  );
  return {
    width,
    depth,
    size,
    radius,
    cs,
    min,
    max,
    climb: Math.floor(profile.step / vertical + 1e-6),
    height: Math.ceil(profile.height / vertical),
  };
}
export function filterFor(settings, options, filter) {
  const names = ['ground', ...(settings.areas ?? []).map(a => a.id)];
  let mask = 0;
  for (const name of options.exclude ?? []) {
    check(names.includes(name), 'Unknown excluded area ' + name);
    mask |= 1 << names.indexOf(name);
  }
  if (filter) {
    filter.excludeFlags = mask;
    for (let i = 0; i < names.length; i++) filter.setAreaCost(i, 1);
  }
  for (const { area, cost } of options.costs ?? []) {
    check(names.includes(area), 'Unknown traversal area ' + area);
    filter?.setAreaCost(names.indexOf(area), cost);
  }
}

// Only bounded byte grids cross the storage boundary. Recreate native headers locally.
function installLayer(layer, x, z, index, cache, compressor, g, areaCount) {
  const bytes = atob(layer.data);
  check(
    bytes.length === cells * cells * 3 &&
      Number.isInteger(layer.low) &&
      layer.low >= 0 &&
      Number.isInteger(layer.high) &&
      layer.high >= layer.low &&
      layer.high <= 65535,
    'Invalid surface layer.',
  );
  const header = new R.Raw.dtTileCacheLayerHeader();
  header.magic = R.Detour.DT_TILECACHE_MAGIC;
  header.version = R.Detour.DT_TILECACHE_VERSION;
  header.tx = x;
  header.ty = z;
  header.tlayer = index;
  header.width = header.height = cells;
  header.minx = header.miny = 0;
  header.maxx = header.maxy = cells - 1;
  header.hmin = layer.low;
  header.hmax = layer.high;
  const base = [g.min[0] + x * g.size, g.min[1] + layer.low * vertical, g.min[2] + z * g.size];
  const end = [base[0] + g.size, g.min[1] + layer.high * vertical, base[2] + g.size];
  for (let i = 0; i < 3; i++) {
    header.set_bmin(i, base[i]);
    header.set_bmax(i, end[i]);
  }
  const inputs = [0, 1, 2].map(i => {
    const a = new R.UnsignedCharArray();
    a.copy(Uint8Array.from(bytes.slice(i * cells * cells, (i + 1) * cells * cells), c => c.charCodeAt(0)));
    return a;
  });
  const tile = new R.TileCacheData();
  try {
    check(
      inputs[1].getHeapView().every(a => a === 63 || a <= areaCount),
      'Invalid area.',
    );
    check(
      !R.statusFailed(R.buildTileCacheLayer(compressor, header, ...inputs, tile)),
      'Layer compression failed.',
    );
    check(!R.statusFailed(cache.addTile(tile).status), 'Tile installation failed.');
  } finally {
    inputs.forEach(a => a.destroy());
    R.Raw.destroy(header);
  }
}

export function openSurface(settings, profile, tiles) {
  const g = grid(settings, profile);
  const mesh = new R.NavMesh(),
    cache = new R.TileCache();
  const allocator = new R.Raw.RecastLinearAllocator(128 * 1024);
  const compressor = new R.Raw.RecastFastLZCompressor();
  const links = (settings.links ?? []).flatMap((l, i) =>
    profile.abilities?.includes(l.kind)
      ? [
          {
            startPosition: xyz(l.from),
            endPosition: xyz(l.to),
            radius: l.radius,
            bidirectional: l.bidirectional,
            flags: 32768,
            userId: i + 1,
            area: 15,
          },
        ]
      : [],
  );
  const process = new R.TileCacheMeshProcess((params, areas, flags) => {
    for (let i = 0; i < params.polyCount(); i++) {
      const a = areas.get(i) === 63 ? 0 : areas.get(i);
      areas.set(i, a);
      flags.set(i, 1 << a);
    }
    if (links.length) params.setOffMeshConnections(links);
  });
  const maxTiles = 2 ** Math.ceil(Math.log2(g.width * g.depth * 4));
  const navParams = R.NavMeshParams.create({
    orig: xyz(g.min),
    tileWidth: g.size,
    tileHeight: g.size,
    maxTiles,
    maxPolys: 4194304 / maxTiles,
  });
  const params = R.DetourTileCacheParams.create({
    orig: g.min,
    cs: g.cs,
    ch: vertical,
    width: cells,
    height: cells,
    walkableHeight: g.height * vertical,
    walkableRadius: g.radius * g.cs,
    walkableClimb: g.climb * vertical,
    maxSimplificationError: 1,
    maxTiles,
    maxObstacles: 64,
  });
  let q;
  function destroy() {
    if (q) {
      R.Raw.destroy(q.defaultFilter.raw);
      q.destroy();
    }
    cache.destroy();
    mesh.destroy();
    for (const raw of [process.raw, allocator, compressor, navParams.raw, params.raw]) R.Raw.destroy(raw);
  }
  try {
    check(
      tiles?.length === g.width * g.depth &&
        mesh.initTiled(navParams) &&
        cache.init(params, allocator, compressor, process),
      'Invalid tiled surface.',
    );
    for (const [i, tile] of tiles.entries()) {
      const x = i % g.width,
        z = Math.floor(i / g.width);
      check(tile.layers.length <= 4, 'Too many overlapping floors.');
      tile.layers.forEach((l, j) => installLayer(l, x, z, j, cache, compressor, g, settings.areas?.length ?? 0));
      check(!R.statusFailed(cache.buildNavMeshTilesAt(x, z, mesh)), 'Tile construction failed.');
    }
    q = new R.NavMeshQuery(mesh, { maxNodes: 4096 });
    return {
      mesh,
      cache,
      settings,
      profile,
      destroy,
      query: (options, operation) => route(mesh, q, settings, options, operation),
    };
  } catch (e) {
    destroy();
    throw e;
  }
}

// Detour JS lacks findDistanceToWall. Split tile edges at passable portals
// and search only connected ground polygons intersecting the search disk.
function wallDistance(mesh, filter, start, radius) {
  const p = array(start.nearestPoint);
  const queue = new Set([start.nearestRef]);
  let best = radius,
    hit;
  for (const ref of queue) {
    if (queue.size > 2048) return { found: false, reason: 'budget' };
    const { tile, poly } = mesh.getTileAndPolyByRefUnsafe(ref);
    const portals = Array.from({ length: poly.vertCount() }, () => []);
    for (let i = poly.firstLink(); i !== R.Detour.DT_NULL_LINK; ) {
      const link = tile.links(i);
      i = link.next();
      const next = mesh.getTileAndPolyByRefUnsafe(link.ref()).poly;
      if (next.getType() || !(next.flags() & filter.includeFlags) || next.flags() & filter.excludeFlags) continue;
      portals[link.edge()].push(link);
    }
    const vertex = i => [0, 1, 2].map(k => tile.verts(poly.verts(i) * 3 + k));
    for (const [edge, links] of portals.entries()) {
      const a = vertex(edge),
        b = vertex((edge + 1) % portals.length);
      const dx = b[0] - a[0],
        dz = b[2] - a[2],
        len = Math.hypot(dx, dz);
      if (!len) continue;
      const t = ((p[0] - a[0]) * dx + (p[2] - a[2]) * dz) / (len * len);
      function visit(lo, hi, neighbor) {
        if (hi <= lo) return;
        const u = Math.max(lo, Math.min(hi, t));
        const x = p[0] - a[0] - u * dx,
          z = p[2] - a[2] - u * dz,
          distance = Math.hypot(x, z);
        if (distance > best) return;
        if (neighbor) return queue.add(neighbor);
        best = distance;
        hit = {
          found: true,
          distance,
          position: a.map((v, k) => v + u * (b[k] - v)),
          normal: distance ? [x / distance, 0, z / distance] : [dz / len, 0, -dx / len],
        };
      }
      let cursor = 0;
      for (const link of links.sort((a, b) => a.bmin() - b.bmin())) {
        const local = link.side() === 255;
        const lo = local ? 0 : link.bmin() / 255,
          hi = local ? 1 : link.bmax() / 255;
        visit(cursor, lo);
        visit(lo, hi, link.ref());
        cursor = Math.max(cursor, hi);
      }
      visit(cursor, 1);
    }
  }
  return hit ?? { found: false, reason: 'noWall' };
}

function route(mesh, q, settings, options, operation) {
  const { position, start, destination, snap = 1, seed, radius, smooth = true } = options;
  filterFor(settings, options, q.defaultFilter);
  function project(p) {
    const hit = q.findNearestPoly(xyz(p), { halfExtents: { x: snap, y: snap, z: snap } });
    return hit.success && hit.nearestRef && distance(p, array(hit.nearestPoint)) <= snap ? hit : null;
  }
  const a = project(position ?? start);
  if (!a) return { found: false, reason: 'noStart' };
  if (position) return { found: true, position: array(a.nearestPoint) };
  if (seed !== undefined) {
    R.setRandomSeed(seed);
    for (let i = 0; i < 32; i++) {
      const hit = q.findRandomPointAroundCircle(a.nearestPoint, radius, { startRef: a.nearestRef });
      if (hit.success && distance(start, array(hit.randomPoint)) <= radius)
        return { found: true, position: array(hit.randomPoint) };
    }
    return { found: false, reason: 'sampleLimit' };
  }
  if (operation === 'navigation.distanceToWall') return wallDistance(mesh, q.defaultFilter, a, radius);
  if (operation === 'navigation.raycast' || operation === 'navigation.moveAlongSurface') {
    const origin = array(a.nearestPoint),
      end = xyz(destination);
    end.y = origin[1];
    const length = Math.hypot(end.x - origin[0], end.z - origin[2]);
    const ray = operation === 'navigation.raycast';
    if (!ray) check(length <= 10, 'Local moves are limited to 10 metres.');
    const r = ray
      ? q.raycast(a.nearestRef, a.nearestPoint, end)
      : q.moveAlongSurface(a.nearestRef, a.nearestPoint, end);
    // The JS binding supplies no ray path buffer. DT_BUFFER_TOO_SMALL
    // applies to the optional corridor only, not the fraction or normal.
    if (!r.success || r.status & R.Detour.DT_OUT_OF_NODES || (!ray && r.status & R.Detour.DT_BUFFER_TOO_SMALL))
      return { found: false, reason: 'budget' };
    if (ray) {
      const fraction = Math.min(1, r.t);
      return {
        found: true,
        blocked: r.t <= 1,
        fraction,
        distance: length * fraction,
        xz: [0, 2].map(i => origin[i] + (destination[i] - origin[i]) * fraction),
        ...(r.t <= 1 && r.t > 0 && { normal: array(r.hitNormal) }),
      };
    }
    const result = array(r.resultPosition);
    const h = q.closestPointOnPoly(r.visited.at(-1) ?? a.nearestRef, r.resultPosition);
    if (!h.success) return { found: false, reason: 'noHeight' };
    result[1] = h.closestPoint.y;
    return { found: true, position: result, reached: Math.hypot(result[0] - end.x, result[2] - end.z) < 0.001 };
  }
  const b = project(destination);
  if (!b) return { found: false, reason: 'noDestination' };
  const path = q.findPath(a.nearestRef, b.nearestRef, a.nearestPoint, b.nearestPoint, { maxPathPolys: 1024 });
  const limited = R.Detour.DT_BUFFER_TOO_SMALL | R.Detour.DT_OUT_OF_NODES;
  let straight;
  try {
    if (path.status & limited) return { found: false, reason: 'budget' };
    if (
      !path.success ||
      path.status & R.Detour.DT_PARTIAL_RESULT ||
      !path.polys.size ||
      path.polys.get(path.polys.size - 1) !== b.nearestRef
    )
      return { found: false, reason: 'disconnected' };
    straight = q.findStraightPath(a.nearestPoint, b.nearestPoint, path.polys, {
      maxStraightPathPoints: 512,
      straightPathOptions: smooth ? 0 : 2,
    });
    if (!straight.success || straight.status & limited) return { found: false, reason: 'budget' };
    const points = [],
      links = [];
    let length = 0;
    for (let i = 0; i < straight.straightPathCount; i++) {
      const p = [0, 1, 2].map(k => straight.straightPath.get(i * 3 + k));
      if (i) length += distance(points[i - 1], p);
      points.push(p);
      if (straight.straightPathFlags.get(i) & 4) {
        const ref = straight.straightPathRefs.get(i);
        const link = mesh.getOffMeshConnectionByRef(ref);
        const j = path.polys.getHeapView().indexOf(ref);
        check(j > 0, 'Missing link approach polygon.');
        const ends = mesh.getOffMeshConnectionPolyEndPoints(path.polys.get(j - 1), ref);
        check(ends.success, 'Invalid link endpoints.');
        links.push({ index: i, id: settings.links[link.userId() - 1].id, exit: array(ends.end) });
      }
    }
    return { found: true, points, links, length };
  } finally {
    path.polys.destroy();
    straight?.straightPath.destroy();
    straight?.straightPathRefs.destroy();
    straight?.straightPathFlags.destroy();
  }
}
