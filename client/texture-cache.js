import { SRGBColorSpace, Texture } from 'three';
import { OperationError } from './operations.js';

export const textureIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };

async function loadTexture(id, signal) {
  try {
    const response = await fetch(`/assets/${id}`, { signal });
    if (response.status === 404) throw new OperationError('TEXTURE_NOT_FOUND', 'No uploaded texture has that ID.');
    if (!response.ok) throw new Error('Texture download failed.');
    const image = await createImageBitmap(await response.blob(), {
      imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
    });
    const texture = new Texture(image);
    texture.colorSpace = SRGBColorSpace;
    texture.flipY = false;
    texture.needsUpdate = true;
    return texture;
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError('TEXTURE_LOAD_FAILED', 'The browser could not download or decode the texture.');
  }
}

export function createTextureCache() {
  const textures = new Map();
  return {
    acquire(id) {
      let entry = textures.get(id);
      if (!entry) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        entry = { users: 0, controller, ready: loadTexture(id, signal) };
        textures.set(id, entry);
      }
      entry.users++;
      return {
        ready: entry.ready,
        release() {
          if (--entry.users !== 0) return;
          textures.delete(id);
          entry.controller.abort();
          entry.ready.then(texture => {
            texture.dispose();
            texture.image.close();
          }, () => {});
        },
      };
    },
  };
}
