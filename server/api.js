import { randomUUID } from 'node:crypto';
import { describeOperation, invalid } from '../client/operations.js';
import { captureOperation, markOperation, poseOperation, sceneOperations } from '../client/api-schema.js';
import { failure } from '../client/protocol.js';
import { meshListOperation, listMeshes } from './meshes.js';
import { statusOperation } from './screenshots.js';
import { listOperation, listTextures, uploadOperation, uploadTexture } from './textures.js';

export function createApi(limits, screenshots) {
  const operations = [
    describeOperation, ...Object.values(sceneOperations(limits)), poseOperation, markOperation,
    captureOperation, statusOperation, uploadOperation, listOperation, meshListOperation,
  ];
  const definitions = new Map(operations.map(definition => [definition.name, definition]));

  return async function execute(operation, params, signal) {
    const definition = definitions.get(operation);
    if (!definition) return failure(randomUUID(), 'UNKNOWN_OPERATION', 'This operation is not registered.');
    const error = invalid(params, definition.parameters);
    if (error) return failure(randomUUID(), 'INVALID_PARAMETERS', error);
    if (operation === describeOperation.name) {
      return { requestId: randomUUID(), success: true, result: { operations } };
    }
    if (operation === uploadOperation.name) return uploadTexture(params, signal);
    if (operation === listOperation.name) return listTextures();
    if (operation === meshListOperation.name) return listMeshes();
    return screenshots.execute(operation, params, signal);
  };
}
