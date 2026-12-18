import { limits, queryLimits, frameLimits } from '../client/navigation-format.js';
import { terrainOperations } from '../client/terrain-schema.js';
import { listTerrain, uploadTerrain } from './terrain.js';
import { OperationError } from '../client/operations.js';
import { randomUUID } from 'node:crypto';
import { describe, describeOperation, invalid, object } from '../client/operations.js';
import { statusDiagnostic, viewerStatus, captureOperation, inputModeOperations, markOperation, parentSnapshotOperation, poseOperation, sceneLoadOperation, thumbsticksOperation } from '../client/api-schema.js';
import { profileOperation } from '../client/frame-profiler.js';
import { failure } from '../client/protocol.js';
import { meshListOperation, listMeshes } from './meshes.js';
import { statusOperation } from './screenshots.js';
import { listOperation, listTextures, uploadOperation, uploadTexture } from './textures.js';
import { exportGlb, glbExportOperation } from './glb-export.js';

const number = { type: 'number' };
const quota = object({ used: number, limit: number, remaining: number }, ['used', 'limit', 'remaining']);
const numericFields = fields => object(Object.fromEntries(Object.keys(fields).map(k => [k, number])), Object.keys(fields));
const quotas = {
  navigationMaps: quota,
  navigationLimits: object({ map: numericFields(limits), query: numericFields(queryLimits), frame: numericFields(frameLimits) },
    ['map', 'query', 'frame']),
  objects: quota, instances: quota, lights: quota, particles: quota,
  behaviors: object(Object.fromEntries(['physics', 'gravitySettings', 'state', 'motion', 'control', 'pressable', 'timer', 'trigger', 'volume', 'navigation'].map(k => [k, quota]))),
  maxDimension: number, maxScale: number, maxBatchOperations: number, maxBatchActions: number, maxRequestBytes: number,
};
const capacity = { name: 'api.capacity', description: 'Read configured limits and current saved scene usage.',
  parameters: object(), response: object(quotas, Object.keys(quotas)) };

export function createApi(scene, screenshots, queryViewer, { version, maxRequestBytes, connected } = {}) {
  const operations = [
    describeOperation, capacity, statusDiagnostic, ...scene.operations, glbExportOperation, poseOperation, markOperation, parentSnapshotOperation, sceneLoadOperation,
    ...inputModeOperations, thumbsticksOperation, captureOperation, statusOperation, profileOperation, uploadOperation, listOperation, meshListOperation, terrainOperations.upload, terrainOperations.list,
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
      return { requestId: randomUUID(), success: true, result: describe(operations, params) };
    }
    if (definition === capacity) {
      return { requestId: randomUUID(), success: true, result: { ...scene.capacity(), maxRequestBytes } };
    }
    if (definition === statusDiagnostic) {
      const result = { serverVersion: version, connected: connected(), viewerVersion: null,
        sceneLoaded: null, immersive: null, trackingAvailable: null, lastError: null };
      if (result.connected) {
        const reply = await queryViewer(operation, params, signal);
        if (reply.success && !invalid(reply.result, viewerStatus.response)) Object.assign(result, reply.result);
        else {
          result.connected = connected();
          result.lastError = reply.success ? 'INVALID_RESPONSE' : reply.error.code;
        }
      }
      return { requestId: randomUUID(), success: true, result };
    }
    if (operation === uploadOperation.name) return uploadTexture(params, signal);
    if (operation === listOperation.name) return listTextures();
    if (operation === meshListOperation.name) return listMeshes();
    if (operation === glbExportOperation.name) {
      const requestId = randomUUID();
      try {
        return { requestId, success: true, result: await exportGlb(params, scene.authoredGeometry(), signal) };
      } catch (error) {
        if (error instanceof OperationError) return failure(requestId, error.code, error.message);
        if (!signal?.aborted) console.error('GLB export failed:', error);
        return failure(requestId, 'EXECUTION_FAILED', 'The server could not create the GLB. Check the server log for details.');
      }
    }
    if (operation === terrainOperations.list.name) {
      return { requestId: randomUUID(), success: true, result: await listTerrain() };
    }
    if (operation === terrainOperations.upload.name) {
      try {
        return { requestId: randomUUID(), success: true, result: await uploadTerrain(params, signal) };
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        return failure(randomUUID(), error.code, error.message);
      }
    }
    if (definition === sceneLoadOperation || definition === thumbsticksOperation) {
      const reply = await queryViewer(operation, params, signal);
      if (reply.success && invalid(reply.result, definition.response, 'result')) {
        return failure(reply.requestId, 'INVALID_RESPONSE', `The viewer returned invalid data for ${operation}.`);
      }
      return reply;
    }
    if (definition === profileOperation || inputModeOperations.includes(definition)) return queryViewer(operation, params, signal);
    return screenshots.execute(operation, params, signal);
  };
}
