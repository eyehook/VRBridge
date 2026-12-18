import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sceneDirectory = fileURLToPath(new URL('../scene-data/', import.meta.url));
export const meshDirectory = join(sceneDirectory, 'meshes');
export const textureDirectory = join(sceneDirectory, 'textures');
export const instanceFilename = /^instances-[a-f0-9-]{36}\.bin$/;
export const terrainDirectory = join(sceneDirectory, 'terrain');

export async function checkAssetFile(path) {
  const file = await stat(path);
  if (!file.isFile() || !file.size) throw new Error('Expected a nonempty asset file.');
  await access(path, constants.R_OK);
}

// Staged bytes are never part of the scene definition or the viewer snapshot.
export const surfacePayload = Symbol('surfacePayload');
