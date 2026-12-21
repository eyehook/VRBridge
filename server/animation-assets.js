import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { mapPlayers, packPlayers, unpackPlayers } from '../client/animation-player.js';
import { mapAnimationAssets } from '../client/animation-assets.js';

const maxBytes = 64 * 1024 * 1024;
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = new WeakMap();

export function animationId(data) {
  if (!ids.has(data)) ids.set(data, digest(JSON.stringify(data)));
  return ids.get(data);
}

export function packAnimations(message) {
  const animationData = {};
  const indexed = mapAnimationAssets(message, data => {
    const id = animationId(data);
    animationData[id] = data;
    return id;
  });
  const body = mapPlayers(indexed, packPlayers);
  return Object.keys(animationData).length ? { ...body, animationData } : body;
}

export function animationStorage(directory) {
  const folder = join(directory, 'clips');
  const path = id => join(folder, id + '.json.gz');
  let current = new Set();

  async function read(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid animation reference.');
    const bytes = await decompress(await readFile(path(id)), { maxOutputLength: maxBytes });
    if (digest(bytes) !== id) throw new Error('Animation checksum mismatch: ' + id);
    const data = JSON.parse(bytes);
    ids.set(data, id);
    return data;
  }

  async function load(packed) {
    const body = mapPlayers(packed, unpackPlayers);
    const data = new Map();
    mapAnimationAssets(body, id => data.set(id, null));
    for (const id of data.keys()) data.set(id, await read(id));
    current = new Set(data.keys());
    return mapAnimationAssets(body, id => data.get(id));
  }

  async function stage(source, staged, signal) {
    const { animationData = {}, ...body } = packAnimations(source);
    const next = new Set(Object.keys(animationData));
    if (next.size) await mkdir(folder, { recursive: true });
    for (const id of next) {
      if (current.has(id)) continue;
      const json = JSON.stringify(animationData[id]);
      if (Buffer.byteLength(json) > maxBytes) throw new Error('Animation asset exceeds 64 MiB.');
      const temporary = join(folder, randomUUID() + '.tmp');
      try {
        await writeFile(temporary, await compress(json), { flag: 'wx', signal });
        await rename(temporary, path(id));
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
      staged.push(path(id));
    }
    async function committed() {
      const previous = current;
      current = next;
      for (const id of previous) if (!next.has(id)) await rm(path(id), { force: true }).catch(() => {});
    }
    return { body, committed };
  }
  return { load, stage };
}
