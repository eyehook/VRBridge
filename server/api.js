import { randomUUID } from 'node:crypto';
import { describeOperation, invalid } from '../client/operations.js';
import { captureOperation, inputModeOperations, markOperation, parentSnapshotOperation, poseOperation } from '../client/api-schema.js';
import { failure } from '../client/protocol.js';
import { meshListOperation, listMeshes } from './meshes.js';
import { statusOperation } from './screenshots.js';
import { listOperation, listTextures, uploadOperation, uploadTexture } from './textures.js';

export function createApi(scene, screenshots, queryViewer) {
  const operations = [
    describeOperation, ...scene.operations, poseOperation, markOperation, parentSnapshotOperation,
    ...inputModeOperations, captureOperation, statusOperation, uploadOperation, listOperation, meshListOperation,
  ];
  const sceneNames = new Set(scene.operations.map(({ name }) => name));
  const definitions = new Map(operations.map(definition => [definition.name, definition]));

  return async function execute(operation, params, signal) {
    const definition = definitions.get(operation);
    if (!definition) return failure(randomUUID(), 'UNKNOWN_OPERATION', 'This operation is not registered.');
    if (sceneNames.has(operation)) return scene.execute(operation, params, signal);
    const error = invalid(params, definition.parameters);
    if (error) return failure(randomUUID(), 'INVALID_PARAMETERS', error);
    if (operation === describeOperation.name) {
      return { requestId: randomUUID(), success: true, result: { operations } };
    }
    if (operation === uploadOperation.name) return uploadTexture(params, signal);
    if (operation === listOperation.name) return listTextures();
    if (operation === meshListOperation.name) return listMeshes();
    if (inputModeOperations.includes(definition)) return queryViewer(operation, params, signal);
    return screenshots.execute(operation, params, signal);
  };
}
