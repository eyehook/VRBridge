import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshLambertMaterial } from 'three';
import { floorExtent } from './ground.js';
import { fetchHeightfield } from './heightfield.js';

const tileCells = 128;
const coarseStride = 32;
const refineEvery = 16;
const subdivisionsPerFrame = 1;
const coarsenMargin = 24;

function buildTile(field, tile, stride) {
  const { columns, rows, step, bounds, sample } = field;
  const positions = [], normals = [], uvs = [], indices = [];
  const vertices = new Map();
  function vertex(x, z) {
    const key = z * columns + x;
    if (vertices.has(key)) return vertices.get(key);
    const id = positions.length / 3;
    const west = Math.max(0, x - 1), east = Math.min(columns - 1, x + 1);
    const north = Math.max(0, z - 1), south = Math.min(rows - 1, z + 1);
    const nx = (sample(west, z) - sample(east, z)) / ((east - west) * step);
    const nz = (sample(x, north) - sample(x, south)) / ((south - north) * step);
    const norm = Math.hypot(nx, 1, nz);
    positions.push((x - tile.x) * step, sample(x, z), (z - tile.z) * step);
    normals.push(nx / norm, 1 / norm, nz / norm);
    uvs.push((bounds.minX + x * step) / floorExtent, -(bounds.minZ + z * step) / floorExtent);
    vertices.set(key, id);
    return id;
  }

  // Every tile uses the original samples along its border. Coarse cells
  // touching an edge fan out to the shared vertices, so neighbors can change
  // resolution independently without opening a seam.
  function triangle(ax, az, bx, bz, cx, cz, splitAB, splitAC) {
    const a = vertex(ax, az), b = vertex(bx, bz), c = vertex(cx, cz);
    const edge = (x, z) => {
      const length = Math.max(Math.abs(x - ax), Math.abs(z - az));
      const dx = Math.sign(x - ax), dz = Math.sign(z - az);
      return Array.from({ length: length - 1 }, (_, i) => vertex(ax + (i + 1) * dx, az + (i + 1) * dz));
    };
    if (!splitAB && !splitAC) {
      indices.push(a, b, c);
      return;
    }
    const ab = splitAB ? edge(bx, bz) : [];
    const ac = splitAC ? edge(cx, cz) : [];
    // Split the first edge with C as a fan, then split A–C on its adjacent triangle.
    const chain = [a, ...ab, b];
    for (let i = 1; i < chain.length - 1; i++) indices.push(chain[i], chain[i + 1], c);
    const other = [a, ...ac, c];
    for (let i = 0; i < other.length - 1; i++) indices.push(other[i], chain[1], other[i + 1]);
  }

  for (let z = tile.z; z < tile.endZ; z += stride) {
    const south = Math.min(z + stride, tile.endZ);
    for (let x = tile.x; x < tile.endX; x += stride) {
      const east = Math.min(x + stride, tile.endX);
      triangle(x, z, x, south, east, z, x === tile.x && south - z > 1, z === tile.z && east - x > 1);
      triangle(east, south, east, z, x, south, east === tile.endX && south - z > 1,
        south === tile.endZ && east - x > 1);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

async function createTiles(field, material, spawn, signal) {
  const group = new Group();
  const tiles = [];
  const { columns, rows, step, bounds } = field;

  for (let z = 0; z < rows - 1; z += tileCells) {
    for (let x = 0; x < columns - 1; x += tileCells) {
      tiles.push({ x, z, endX: Math.min(x + tileCells, columns - 1), endZ: Math.min(z + tileCells, rows - 1) });
    }
  }

  function replace(tile, stride) {
    const geometry = buildTile(field, tile, stride);
    if (tile.mesh) {
      tile.mesh.geometry.dispose();
      tile.mesh.geometry = geometry;
    } else {
      tile.mesh = new Mesh(geometry, material);
      tile.mesh.position.set(bounds.minX + tile.x * step, 0, bounds.minZ + tile.z * step);
      group.add(tile.mesh);
    }
    tile.stride = stride;
  }

  function distance(tile, u, v) {
    return Math.hypot(Math.max(tile.x - u, u - tile.endX, 0), Math.max(tile.z - v, v - tile.endZ, 0));
  }

  function desiredStride(distance) {
    if (distance <= 48) return 1;
    if (distance <= 128) return 2;
    if (distance <= 320) return 4;
    if (distance <= 640) return 8;
    return distance <= 1280 ? 16 : coarseStride;
  }

  const spawnU = (spawn[0] - bounds.minX) / step;
  const spawnV = (spawn[1] - bounds.minZ) / step;
  function dispose() {
    group.removeFromParent();
    for (const tile of tiles) tile.mesh?.geometry.dispose();
  }

  try {
    let deadline = performance.now() + 8;
    for (const tile of tiles) {
      if (performance.now() >= deadline) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        deadline = performance.now() + 8;
      }
      replace(tile, distance(tile, spawnU, spawnV) <= 48 ? 1 : coarseStride);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  let cellX, cellZ;
  let pending = [];
  return {
    group,
    update(x, z) {
      const nextX = Math.floor((x - bounds.minX) / step / refineEvery);
      const nextZ = Math.floor((z - bounds.minZ) / step / refineEvery);
      if (cellX !== nextX || cellZ !== nextZ) {
        cellX = nextX;
        cellZ = nextZ;
        pending = [];
        for (const tile of tiles) {
          const d = distance(tile, cellX * refineEvery, cellZ * refineEvery);
          const stride = desiredStride(d);
          if (stride > tile.stride && desiredStride(d - coarsenMargin) <= tile.stride) continue;
          if (stride !== tile.stride) pending.push({ tile, stride, distance: d });
        }
        pending.sort((a, b) => a.distance - b.distance);
      }
      for (let i = 0; pending.length && i < subdivisionsPerFrame; i++) {
        const { tile, stride } = pending.shift();
        replace(tile, stride);
      }
    },
    dispose,
  };
}

export function createTerrain(scene, onChange, load = fetchHeightfield) {
  const material = new MeshLambertMaterial();
  let active, selection;
  let receiveShadow = false;
  let revision = 0;

  return {
    get active() { return !!active; },
    get bounds() { return active?.field.bounds; },
    get spawn() { return selection?.spawn; },
    slopeDegrees(x, z) { return active?.field.slopeDegrees(x, z) ?? null; },
    height(x, z, maxGrade) { return active?.field.height(x, z, maxGrade) ?? null; },
    intersect(origin, direction, target) { return active.field.intersect(origin, direction, target); },
    setReceiveShadow(enabled) {
      receiveShadow = enabled;
      if (active) for (const mesh of active.tiles.group.children) mesh.receiveShadow = enabled;
    },
    setMaterial(source) {
      material.color.copy(source.color);
      if (material.map !== source.map) {
        material.map = source.map;
        material.needsUpdate = true;
      }
    },
    update(x, z) { active?.tiles.update(x, z); },
    async set(next, asset, signal) {
      const current = ++revision;
      if (JSON.stringify(next) === JSON.stringify(selection ?? null)) return;
      let field, tiles;
      if (next) {
        if (!asset || asset.id !== next.terrainId) throw new Error('Terrain asset is unavailable.');
        field = await load(asset, next.origin, signal);
        signal?.throwIfAborted();
        if (current !== revision) return;
        tiles = await createTiles(field, material, next.spawn, signal);
      }
      if (current !== revision || signal?.aborted) {
        tiles?.dispose();
        signal?.throwIfAborted();
        return;
      }
      active?.tiles.dispose();
      active = next ? { field, tiles } : undefined;
      selection = next;
      if (active) {
        for (const mesh of tiles.group.children) mesh.receiveShadow = receiveShadow;
        scene.add(tiles.group);
      }
      onChange();
    },
  };
}
