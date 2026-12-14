import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { Box3, Vector3 } from 'three';
import { navigationInputs } from '../client/navigation-geometry.js';
import { primitive } from '../client/primitive.js';
import { OperationError } from '../client/operations.js';
import { readMeshBounds } from './meshes.js';

import { format, checkLimit } from '../client/navigation-format.js';
export { format, checkLimit, dimensions } from '../client/navigation-format.js';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

export function settingsOf({ name, bounds, resolution, profile }) {
  return { name, bounds, resolution, profile };
}

// Content-addressed assets supply stable identities. Cache local bounds only
// within a refresh so moving an object into the padded region is observable.
export async function capture(snapshot, settings, cache = new Map()) {
  const { bounds, profile } = settings;
  const region = new Box3(new Vector3().fromArray(bounds.min), new Vector3().fromArray(bounds.max));
  region.expandByVector(new Vector3(profile.radius, Math.max(profile.maxDrop, profile.maxStep), profile.radius));
  region.max.y += profile.height;
  const { surfaces, blockers } = navigationInputs(snapshot);
  const rows = [], entities = new Set(), support = new Set(), meshIds = new Set();
  const objects = new Map(Array.from(snapshot.objects.values(), o => [o.id, o]));
  for (const { object, matrix } of surfaces) {
    const { id, type, geometry, meshId, walkable, collidable } = object;
    const key = meshId ?? canonical([type, geometry]);
    if (!cache.has(key)) {
      if (meshId) cache.set(key, await readMeshBounds(meshId));
      else {
        const g = primitive[type](geometry);
        g.computeBoundingBox();
        cache.set(key, g.boundingBox);
      }
    }
    const box = cache.get(key);
    if (!box) throw new Error('Missing mesh ' + meshId + ' for ' + id);
    if (!region.intersectsBox(box.clone().applyMatrix4(matrix))) continue;
    if (meshId) meshIds.add(meshId);
    rows.push({ id, type, geometry, meshId, walkable, collidable, matrix: matrix.toArray() });
    for (let o = object; o; o = objects.get(o.parent?.id)) {
      entities.add(o.id);
      if (walkable) support.add(o.id);
    }
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  const terrain = snapshot.terrain && { terrainId: snapshot.terrain.terrainId, origin: snapshot.terrain.origin };
  const inputs = { entities: [...entities].sort(), support: [...support].sort(), meshes: [...meshIds].sort(),
    blockers: blockers.sort(), terrainId: terrain?.terrainId ?? null };
  const fingerprint = digest(canonical({ format, settings, rows, inputs, terrain: terrain ?? null }));
  return { inputs, fingerprint, rows, terrain };
}

export function stale(row, staleReason) {
  return { ...row, summary: { ...row.summary, fresh: false, staleReason } };
}

export async function refreshMaps(maps, snapshot) {
  const cache = new Map();
  const next = [];
  for (const row of maps) {
    if (!row.summary.fresh) next.push(row);
    else {
      try {
        const { fingerprint } = await capture(snapshot, settingsOf(row.summary), cache);
        next.push(fingerprint === row.fingerprint ? row : stale(row, 'inputsChanged'));
      } catch (error) {
        next.push(stale(row, ('inputsUnavailable: ' + error.message).slice(0, 128)));
      }
    }
  }
  return next.every((row, i) => row === maps[i]) ? maps : next;
}

export async function runBake(data, signal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./navigation-worker.js', import.meta.url), { workerData: data });
  const listener = new AbortController();
  try {
    return await new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true, signal: listener.signal });
      worker.once('message', result => result.error
        ? reject(new OperationError(result.code ?? 'NAVIGATION_UNAVAILABLE', result.error)) : resolve(result));
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Navigation worker exited with code ' + code)));
    });
  } finally {
    listener.abort();
    await worker.terminate();
  }
}
