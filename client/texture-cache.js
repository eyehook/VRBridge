import { SRGBColorSpace, Texture } from 'three';
import { createResourceCache } from './resource-cache.js';
import { OperationError } from './operations.js';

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
  return createResourceCache(loadTexture, texture => {
    texture.dispose();
    texture.image.close();
  });
}
