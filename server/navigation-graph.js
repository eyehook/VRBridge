import { tileGrid } from '../client/navigation-format.js';
import { Vector3 } from 'three';
import { crossings } from '../client/navigation-crossing.js';
import { checkLimit, dimensions, format } from './navigation.js';

// Iterative Kosaraju avoids a call stack proportional to the number of
// reachable samples. Columns, outgoing neighbors and roots use fixed order.
function regions(nodes) {
  const reverse = nodes.map(() => []), order = [], seen = new Uint8Array(nodes.length);
  for (const [i, node] of nodes.entries()) {
    for (const [j] of node.edges) reverse[j].push(i);
  }
  for (let i = 0; i < nodes.length; i++) {
    if (seen[i]) continue;
    const stack = [[i, 0]];
    seen[i] = 1;
    while (stack.length) {
      const top = stack.at(-1), edges = nodes[top[0]].edges;
      if (top[1] === edges.length) {
        order.push(stack.pop()[0]);
        continue;
      }
      const [j] = edges[top[1]++];
      if (!seen[j]) {
        seen[j] = 1;
        stack.push([j, 0]);
      }
    }
  }
  let count = 0;
  for (const i of order.reverse()) {
    if (nodes[i].region !== undefined) continue;
    nodes[i].region = count;
    const stack = [i];
    while (stack.length) {
      for (const j of reverse[stack.pop()]) {
        if (nodes[j].region !== undefined) continue;
        nodes[j].region = count;
        stack.push(j);
      }
    }
    count++;
  }
  return count;
}

// Include the footprint beyond each border so thin obstacles and surfaces
// crossing a seam refine both sides. Inspect terrain vertices, not just corners.
function refinement({ rows, field }, { bounds: { min }, resolution, profile }) {
  return (x0, z0, x1, z1) => {
    const left = min[0] + x0 * resolution - profile.radius;
    const right = min[0] + x1 * resolution + profile.radius;
    const top = min[2] + z0 * resolution - profile.radius;
    const bottom = min[2] + z1 * resolution + profile.radius;
    if (rows.some(({ bounds: b }) => b.min.x <= right && b.max.x >= left &&
        b.min.z <= bottom && b.max.z >= top)) return true;
    if (!field) return false;
    const { minX, minZ, maxX, maxZ } = field.bounds;
    if (right < minX || left > maxX || bottom < minZ || top > maxZ) return false;
    if (left < minX || right > maxX || top < minZ || bottom > maxZ) return true;
    const x = Math.floor((left - minX) / field.step), z = Math.floor((top - minZ) / field.step);
    const endX = Math.min(field.columns - 1, Math.ceil((right - minX) / field.step));
    const endZ = Math.min(field.rows - 1, Math.ceil((bottom - minZ) / field.step));
    const y = field.sample(x, z);
    for (let j = z; j <= endZ; j++) for (let i = x; i <= endX; i++) {
      if (field.sample(i, j) !== y) return true;
    }
    return false;
  };
}

export function bakeGraph(geometry, settings, fingerprint, source) {
  const { width, depth, tiled } = dimensions(settings);
  const { resolution, bounds: { min } } = settings;
  const { heights, valid, path } = crossings(geometry, settings);
  const grid = tiled && tileGrid(width, depth, resolution, refinement(geometry, settings));
  const columns = new Map(), nodes = [];
  const samples = grid ? grid.columns : Array(width * depth).keys();
  for (const column of samples) {
    const ids = [], x = column % width, z = Math.floor(column / width);
    columns.set(column, ids);
    const px = min[0] + x * resolution, pz = min[2] + z * resolution;
    for (const y of heights(px, pz)) {
      const point = new Vector3(px, y, pz);
      if (!valid(point)) continue;
      checkLimit('layers', nodes.length + 1);
      ids.push(nodes.length);
      nodes.push({ column, point, edges: [] });
    }
  }
  const cardinals = [[1,0],[0,1],[-1,0],[0,-1]];
  const diagonals = [[1,1],[-1,1],[-1,-1],[1,-1]];
  let edgeCount = 0, bendBytes = 0;
  for (const directions of [cardinals, diagonals]) for (const node of nodes) {
    const x = node.column % width, z = Math.floor(node.column / width);
    const offsets = grid ? Array.from(grid.neighbors(node.column), id =>
      [id % width - x, Math.floor(id / width) - z]) : directions;
    for (const [dx, dz] of offsets) {
      if (Boolean(dx && dz) !== (directions === diagonals)) continue;
      if (x + dx < 0 || x + dx >= width || z + dz < 0 || z + dz >= depth) continue;
      for (const id of columns.get(node.column + dx + dz * width)) {
        if (dx && dz) {
          const via = col => node.edges.some(([j]) => nodes[j].column === col && nodes[j].edges.some(([k]) => k === id));
          if (!via(node.column + dx) || !via(node.column + dz * width)) continue;
        }
        const bends = path(node.point, nodes[id].point);
        if (!bends) continue;
        checkLimit('edges', ++edgeCount);
        if (bends.length) bendBytes += Buffer.byteLength(JSON.stringify(bends));
        checkLimit('bytes', bendBytes + edgeCount * 4 + nodes.length * 10);
        node.edges.push([id, ...bends]);
      }
    }
  }
  const regionCount = regions(nodes);
  const layers = nodes.map(({ column, point, region, edges }) => [column, point.y, region, edges]);
  const bytes = new TextEncoder().encode(JSON.stringify({ format, fingerprint, width, depth, fine: grid ? grid.fine : undefined, layers, source }));
  checkLimit('bytes', bytes.length);
  return { bytes, counts: { columnCount: columns.size, layerCount: nodes.length, edgeCount, regionCount, byteLength: bytes.length } };
}
