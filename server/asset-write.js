import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let pending = Promise.resolve();

// Asset uploads and GLB imports share a writer so failed imports can retire
// their newly created directories before another registration reuses them.
export function withAssetWriter(write) {
  const next = pending.then(write);
  pending = next.catch(() => {});
  return next;
}

export async function storeAsset(directory, id, files, signal) {
  signal?.throwIfAborted();
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, '.asset-'));
  const destination = join(directory, id);
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await writeFile(join(staging, name), bytes, { signal });
    }
    signal?.throwIfAborted();
    await rename(staging, destination);
    return destination;
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    return null;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
