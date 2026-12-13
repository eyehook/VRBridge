import { access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sceneDirectory = fileURLToPath(new URL('../scene-data/', import.meta.url));
export const meshDirectory = join(sceneDirectory, 'meshes');
export const textureDirectory = join(sceneDirectory, 'textures');
export const instanceDirectory = join(sceneDirectory, 'instances');
export const instanceFilename = /^instances-[a-f0-9-]{36}\.bin$/;
export const terrainDirectory = join(sceneDirectory, 'terrain');

export async function checkAssetFile(path) {
  const file = await stat(path);
  if (!file.isFile() || !file.size) throw new Error('Expected a nonempty asset file.');
  await access(path, constants.R_OK);
}

const legacy = fileURLToPath(new URL('../uploads/', import.meta.url));
const assetId = /^[a-f0-9]{64}$/;

async function entries(path) {
  return readdir(path, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

async function stage(source, target, files, cleanup) {
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const temporary = await mkdtemp(join(parent, '.migration-'));
  try {
    const staged = join(temporary, basename(target));
    if (files) await mkdir(staged);
    const paths = root => files ? files.map(name => join(root, name)) : [root];
    for (const [index, from] of paths(source).entries()) {
      if (!(await lstat(from)).isFile()) throw new Error(`Expected a regular scene asset file at ${from}.`);
      await copyFile(from, paths(staged)[index]);
    }
    // An interrupted startup may already have published an identical copy.
    const existing = await lstat(target).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!existing) await rename(staged, target);
    else if (!(files ? existing.isDirectory() : existing.isFile())) {
      throw new Error(`Scene asset migration conflicts with ${target}.`);
    }
    for (const [index, from] of paths(source).entries()) {
      const to = paths(target)[index];
      if (!(await lstat(to)).isFile() || !(await readFile(from)).equals(await readFile(to))) {
        throw new Error(`Scene asset migration conflicts with ${target}.`);
      }
    }
    cleanup.push(async () => {
      if (!files) {
        await rm(source);
        return;
      }
      // Retire the whole directory at once so a restart cannot see a partial asset.
      const retired = await mkdtemp(join(dirname(source), '.migrated-'));
      try {
        await rename(source, join(retired, basename(source)));
      } finally {
        await rm(retired, { recursive: true, force: true });
      }
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function migrateSceneAssets() {
  const cleanup = [];
  for (const [previous, current, files] of [
    [join(legacy, 'meshes'), meshDirectory, ['mesh.bin', 'mesh.json']],
    [legacy, textureDirectory, ['image', 'texture.json']],
  ]) {
    for (const entry of await entries(previous)) {
      if (!assetId.test(entry.name)) continue;
      const source = join(previous, entry.name);
      const names = entry.isDirectory() ? (await readdir(source)).sort() : [];
      if (names.length !== files.length || files.some((name, index) => names[index] !== name)) {
        throw new Error(`Unexpected legacy asset contents at ${source}.`);
      }
      await stage(source, join(current, entry.name), files, cleanup);
    }
  }
  for (const entry of await entries(sceneDirectory)) {
    if (instanceFilename.test(entry.name)) {
      await stage(join(sceneDirectory, entry.name), join(instanceDirectory, entry.name), undefined, cleanup);
    }
  }
  return async () => {
    for (const retire of cleanup) await retire();
  };
}
