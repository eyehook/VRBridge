import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { Quaternion, Vector3 } from 'three';
import { geometryDefaults, markOperation, poseOperation, sceneOperations } from '../client/api-schema.js';
import { createRegistry, invalid, OperationError } from '../client/operations.js';
import { readMeshMetadata } from './meshes.js';
import { readTextureMetadata } from './textures.js';

const directory = new URL('../scene-data/', import.meta.url);
const file = new URL('scene.json', directory);
const savedSceneSchema = sceneOperations({ maxDimension: 1000, maxScale: 1000 }).list.response;

async function loadScene() {
  let bytes;
  try {
    bytes = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { nextId: 0, objects: [] };
    throw error;
  }
  try {
    const { format, nextId, objects } = JSON.parse(bytes);
    if (format !== 1 || !Number.isSafeInteger(nextId) || nextId < 0 || invalid(objects, savedSceneSchema) ||
        new Set(objects.map(object => object.id)).size !== objects.length ||
        objects.some(({ id }) => !/^object-[1-9]\d*$/.test(id) || Number(id.slice(7)) > nextId)) {
      throw new Error('Invalid saved scene contents.');
    }
    return { nextId, objects };
  } catch (error) {
    throw new Error('Could not load scene-data/scene.json. The saved scene was left intact.', { cause: error });
  }
}

async function saveScene(state, signal) {
  const temporary = new URL(`scene-${randomUUID()}.tmp`, directory);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(temporary, JSON.stringify({ format: 1, ...state }), { flag: 'wx', signal });
    signal?.throwIfAborted();
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export async function openScene(limits, transport) {
  return createSceneState(limits, {
    initial: await loadScene(), save: saveScene,
    publish: transport.publishScene, queryViewer: transport.execute,
    meshMetadata: readMeshMetadata, textureMetadata: readTextureMetadata,
  });
}

function prepare(changes, previous) {
  const { position, rotation, material, ...rest } = changes;
  const data = { ...previous, ...rest };
  if (rotation) {
    const length = Math.hypot(...rotation);
    if (Math.abs(length - 1) > 0.001) {
      throw new OperationError('INVALID_PARAMETERS', 'Rotation must be a unit quaternion [x, y, z, w].');
    }
    data.rotation = rotation.map(component => component / length);
  }
  if (material) {
    data.material = { ...data.material, ...material };
    data.material.color = data.material.color.toLowerCase();
    if (data.material.textureId === null) delete data.material.textureId;
  }
  if (Array.isArray(position)) data.position = position;
  return data;
}

export function createSceneState(limits, {
  initial, save, publish, queryViewer, meshMetadata, textureMetadata,
}) {
  let { nextId } = initial;
  let objects = new Map(initial.objects.map(object => [object.id, object]));
  let queue = Promise.resolve();
  const registry = createRegistry();
  const definitions = sceneOperations(limits);
  const operations = Object.values(definitions);

  function lookup(id) {
    const object = objects.get(id);
    if (!object) throw new OperationError('OBJECT_NOT_FOUND', 'No managed object has that ID. Use scene.list to find IDs.');
    return object;
  }

  async function resolve(target, signal) {
    const offset = new Vector3().fromArray(target.offset);
    const operation = target.relativeTo === 'markedPosition' ? markOperation : poseOperation;
    const reply = await queryViewer(operation.name, {}, signal);
    if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
    if (invalid(reply.result, operation.response)) {
      throw new OperationError('INVALID_RESPONSE', 'The viewer returned invalid tracking data.');
    }
    const reference = operation === markOperation ? reply.result : reply.result[target.relativeTo];
    if (!reference.available) {
      if (operation === markOperation) throw new OperationError('MARK_UNAVAILABLE', 'No spatial mark has been confirmed.');
      throw new OperationError('TRACKING_UNAVAILABLE', `${target.relativeTo} tracking is unavailable.`);
    }
    if (reference.orientation) offset.applyQuaternion(new Quaternion().fromArray(reference.orientation));
    const result = offset.add(new Vector3().fromArray(reference.position)).toArray();
    if (!result.every(Number.isFinite)) throw new OperationError('INVALID_PARAMETERS', 'Resolved position must be finite.');
    return result;
  }

  async function validateAssets(data, previous) {
    const textureId = data.material.textureId;
    const textureChanged = textureId !== previous?.material.textureId;
    if (data.meshId && (data.meshId !== previous?.meshId || (textureChanged && textureId))) {
      const mesh = await meshMetadata(data.meshId);
      if (!mesh) throw new OperationError('MESH_NOT_FOUND', 'No uploaded mesh has that ID.');
      if (textureId && !mesh.hasUvs) {
        throw new OperationError('INVALID_PARAMETERS', 'A mesh requires UV coordinates to use a color texture.');
      }
    }
    if (textureId && textureChanged && !await textureMetadata(textureId)) {
      throw new OperationError('TEXTURE_NOT_FOUND', 'No uploaded texture has that ID.');
    }
  }

  async function commit(nextObjects, nextCounter, change, signal) {
    signal?.throwIfAborted();
    await save({ objects: [...nextObjects.values()], nextId: nextCounter }, signal);
    objects = nextObjects;
    nextId = nextCounter;
    publish(change);
  }

  function mutate(definition, handler) {
    registry.registerDefinition(definition, (params, signal) => {
      const task = queue.then(() => {
        signal?.throwIfAborted();
        return handler(params, signal);
      });
      queue = task.catch(() => {});
      return task;
    });
  }

  mutate(definitions.create, async ({ type, geometry, meshId, ...changes }, signal) => {
    const size = { ...geometryDefaults[type], ...geometry };
    if (type === 'cylinder' && size.radiusTop === 0 && size.radiusBottom === 0) {
      throw new OperationError('INVALID_PARAMETERS', 'At least one cylinder radius must be positive.');
    }
    if (objects.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
    const counter = nextId + 1;
    const data = prepare(changes, {
      id: `object-${counter}`, type, ...(meshId ? { meshId } : { geometry: size }),
      position: [0, 1.5, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      material: { color: '#ffffff', roughness: 0.5, metalness: 0, opacity: 1 }, visible: true,
    });
    await validateAssets(data);
    if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
    await commit(new Map(objects).set(data.id, data), counter, { type: 'scene.upsert', object: data }, signal);
    return data;
  });

  mutate(definitions.update, async ({ id, ...changes }, signal) => {
    const previous = lookup(id);
    if (changes.meshId && previous.type !== 'mesh') {
      throw new OperationError('INVALID_PARAMETERS', 'Geometry replacement requires a mesh object.');
    }
    const data = prepare(changes, previous);
    await validateAssets(data, previous);
    if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
    await commit(new Map(objects).set(id, data), nextId, { type: 'scene.upsert', object: data }, signal);
    return data;
  });

  registry.registerDefinition(definitions.get, ({ id }) => lookup(id));
  registry.registerDefinition(definitions.list, () => [...objects.values()]);
  mutate(definitions.delete, async ({ id }, signal) => {
    lookup(id);
    const next = new Map(objects);
    next.delete(id);
    await commit(next, nextId, { type: 'scene.delete', id }, signal);
    return { id, deleted: true };
  });
  mutate(definitions.clear, async (_, signal) => {
    const removed = objects.size;
    await commit(new Map(), nextId, { type: 'scene.clear' }, signal);
    return { removed };
  });

  return {
    operations,
    snapshot: () => ({ type: 'scene.snapshot', objects: [...objects.values()] }),
    execute(operation, params, signal) {
      return registry.dispatch({ requestId: randomUUID(), operation, params }, signal);
    },
  };
}
