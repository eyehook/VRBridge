import { createTransformEvaluator } from '../client/animation.js';
import { animationOperations, registerAnimationOperations, restoreAnimations, saveAnimations } from './animation.js';
import { randomUUID } from 'node:crypto';
import { Quaternion, Vector3 } from 'three';
import { geometryDefaults, geometryIssue, markOperation, poseOperation, primitiveGeometrySchema, sceneOperations } from '../client/api-schema.js';
import { createRegistry, invalid, OperationError } from '../client/operations.js';
import { packInstances, transformBytes, unpackTransforms } from '../client/instance-format.js';
import { generateScatter, scatterCount, scatterGenerator } from './scatter.js';
import { openSceneStorage } from './scene-storage.js';
import { prepareInstance, selectInstances } from './instances.js';
import { readMeshMetadata } from './meshes.js';
import { readTextureMetadata } from './textures.js';

export async function openScene(limits, transport) {
  const { initial, save } = await openSceneStorage();
  return createSceneState(limits, {
    initial, save, publish: transport.publishScene, queryViewer: transport.execute,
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
  let collections = initial.collections ?? new Map();
  let tracks = restoreAnimations(initial.animations ?? [], initial.objects);
  const evaluator = createTransformEvaluator();
  const tracksFor = id => [...tracks.values()].filter(track => track.targetId === id);
  let queue = Promise.resolve();
  const registry = createRegistry();
  const definitions = sceneOperations(limits);
  const operations = [...Object.values(definitions), ...animationOperations];

  function lookup(id) {
    const object = objects.get(id);
    if (!object) throw new OperationError('OBJECT_NOT_FOUND', 'No managed object has that ID. Use scene.list to find IDs.');
    return object;
  }

  function lookupCollection(id) {
    lookup(id);
    const collection = collections.get(id);
    if (!collection) throw new OperationError('OBJECT_NOT_FOUND', 'That object is not an instance collection.');
    return collection;
  }

  function lookupScatter(id) {
    const collection = lookupCollection(id);
    if (!collection.recipe) throw new OperationError('INVALID_PARAMETERS', 'That collection has no scatter recipe.');
    return collection;
  }

  function lookupExplicitCollection(id) {
    const collection = lookupCollection(id);
    if (collection.recipe) throw new OperationError('INVALID_PARAMETERS', 'Change generated instances with scatter.update.');
    return collection;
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

  async function commit(nextObjects, nextCounter, change, signal, nextCollections = collections, binary, nextTracks = tracks) {
    signal?.throwIfAborted();
    await save({ objects: [...nextObjects.values()], nextId: nextCounter, collections: nextCollections,
      animations: saveAnimations(nextTracks) }, signal);
    objects = nextObjects;
    nextId = nextCounter;
    collections = nextCollections;
    tracks = nextTracks;
    publish(change, binary);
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

  registerAnimationOperations({
    registry, mutate, lookup, resolve, getTracks: () => tracks,
    commit: (next, signal, upsert, deleted = []) =>
      commit(objects, nextId, { type: 'scene.animations', upsert, deleted }, signal, collections, undefined, next),
    publishPlayback(next, upsert) {
      tracks = next;
      publish({ type: 'scene.animations', upsert, deleted: [] });
    },
    transform(object, now) {
      evaluator.evaluate(object, tracksFor(object.id), now);
      const { id, pivot = [0, 0, 0], position, rotation, scale } = object;
      return { id, pivot, authored: { position, rotation, scale }, evaluated: {
        position: evaluator.position.toArray(), rotation: evaluator.rotation.toArray(), scale: evaluator.scale.toArray(),
      } };
    },
  });

  async function create({ type, geometry, meshId, instances, recipe, ...changes }, signal) {
    const size = { ...geometryDefaults[type], ...geometry };
    const issue = geometryIssue(type, size);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
    if (objects.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
    const counter = nextId + 1;
    const data = prepare(changes, {
      id: `object-${counter}`, type, ...(meshId ? { meshId } : { geometry: size }),
      position: type === 'instanced' ? [0, 0, 0] : [0, 1.5, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      material: { color: '#ffffff', roughness: 0.5, metalness: 0, opacity: 1 }, visible: true,
    });
    await validateAssets(data);
    if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
    let nextCollections = collections;
    let binary;
    if (type === 'instanced') {
      const count = recipe ? scatterCount(recipe) : instances.length;
      checkCapacity(count);
      const collection = recipe ? generateScatter(recipe, count)
        : { nextId: count, rows: new Map(instances.map((instance, index) => [index + 1, prepareInstance(instance)])) };
      if (recipe) data.generator = scatterGenerator;
      data.instanceCount = count;
      nextCollections = new Map(collections).set(data.id, collection);
      if (count) binary = packInstances(collection.rows);
    }
    await commit(new Map(objects).set(data.id, data), counter, { type: 'scene.upsert', object: data },
      signal, nextCollections, binary);
    return data;
  }
  mutate(definitions.create, create);
  mutate(definitions.createInstances, ({ instances = [], ...params }, signal) =>
    create({ ...params, type: 'instanced', instances }, signal));

  mutate(definitions.createScatter, (params, signal) => create({ ...params, type: 'instanced' }, signal));

  registry.registerDefinition(definitions.getScatter, ({ id }) => ({
    collection: lookup(id), recipe: lookupScatter(id).recipe,
  }));

  mutate(definitions.updateScatter, async ({ id, recipe }, signal) => {
    const current = lookupScatter(id);
    const instanceCount = scatterCount(recipe);
    checkCapacity(Math.max(0, instanceCount - current.rows.size));
    const collection = generateScatter(recipe, instanceCount);
    const object = { ...lookup(id), instanceCount };
    const change = { type: 'scene.upsert', object, resetInstances: true };
    await commit(new Map(objects).set(id, object), nextId, change, signal,
      new Map(collections).set(id, collection), instanceCount ? packInstances(collection.rows) : undefined);
    return object;
  });

  function checkCapacity(added, lastId = 0) {
    let total = 0;
    for (const { rows } of collections.values()) total += rows.size;
    if (added && (total + added > (limits.maxInstances ?? 100000) || lastId + added > 0xffffffff)) {
      throw new OperationError('INSTANCE_LIMIT', 'The scene instance limit or collection ID limit has been reached.');
    }
  }

  async function saveInstances(id, collection, change, signal, binary) {
    const object = { ...lookup(id), instanceCount: collection.rows.size };
    await commit(new Map(objects).set(id, object), nextId, { type: 'scene.instances', id, ...change },
      signal, new Map(collections).set(id, collection), binary);
    return { id, instanceCount: object.instanceCount };
  }

  async function addInstances(id, instances, count, signal, schema) {
    const current = lookupExplicitCollection(id);
    checkCapacity(count, current.nextId);
    const rows = new Map(current.rows);
    const added = new Map();
    let lastId = current.nextId;
    for (const instance of instances) {
      const error = schema && invalid(instance, schema, `transforms[${added.size}]`);
      if (error) throw new OperationError('INVALID_PARAMETERS', error);
      const transform = prepareInstance(instance);
      rows.set(++lastId, transform);
      added.set(lastId, transform);
    }
    const result = await saveInstances(id, { rows, nextId: lastId }, {}, signal, packInstances(added));
    return { ...result, firstId: current.nextId + 1, lastId };
  }
  mutate(definitions.addInstances, ({ id, instances }, signal) => addInstances(id, instances, instances.length, signal));

  const packedOperation = 'instances.addPacked';
  mutate({ name: packedOperation, parameters: {} }, ({ id, bytes }, signal) => {
    const count = bytes.byteLength / transformBytes;
    if (!Number.isInteger(count) || count < 1) {
      throw new OperationError('INVALID_PARAMETERS', 'Send one or more 40-byte transform records.');
    }
    return addInstances(id, unpackTransforms(bytes), count, signal, definitions.addInstances.parameters.properties.instances.items);
  });

  mutate(definitions.updateInstances, async ({ id, instances }, signal) => {
    const current = lookupExplicitCollection(id);
    const found = selectInstances(current.rows, instances.map(instance => instance.id));
    const rows = new Map(current.rows);
    const updated = new Map();
    for (const { id: instanceId, ...changes } of instances) {
      const transform = prepareInstance(changes, found.get(instanceId));
      rows.set(instanceId, transform);
      updated.set(instanceId, transform);
    }
    return saveInstances(id, { ...current, rows }, {}, signal, packInstances(updated));
  });

  mutate(definitions.removeInstances, async ({ id, instanceIds }, signal) => {
    const current = lookupExplicitCollection(id);
    selectInstances(current.rows, instanceIds);
    const rows = new Map(current.rows);
    for (const instanceId of instanceIds) rows.delete(instanceId);
    return saveInstances(id, { ...current, rows }, { removed: instanceIds }, signal);
  });

  registry.registerDefinition(definitions.getInstances, ({ id, instanceIds, offset = 0, limit }) => {
    const { rows } = lookupCollection(id);
    const collection = lookup(id);
    if (!instanceIds && limit === undefined) return { collection };
    const entries = instanceIds ? selectInstances(rows, instanceIds) : rows;
    const instances = [];
    for (const [instanceId, transform] of entries) {
      if (offset-- > 0) continue;
      instances.push({ id: instanceId, ...transform });
      if (instances.length === limit) break;
    }
    return { collection, instances };
  });

  mutate(definitions.update, async ({ id, geometry, ...changes }, signal) => {
    const previous = lookup(id);
    if (changes.meshId && !previous.meshId) {
      throw new OperationError('INVALID_PARAMETERS', 'Geometry replacement requires a mesh object.');
    }
    const data = prepare(changes, previous);
    if (geometry) {
      if (!previous.geometry || !Object.keys(geometry).length) {
        throw new OperationError('INVALID_PARAMETERS', 'Supply a nonempty geometry patch for a primitive object.');
      }
      const patchError = invalid(geometry, primitiveGeometrySchema(previous.type, limits), 'params.geometry');
      if (patchError) throw new OperationError('INVALID_PARAMETERS', patchError);
      data.geometry = { ...previous.geometry, ...geometry };
      const issue = geometryIssue(previous.type, data.geometry);
      if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
    }
    await validateAssets(data, previous);
    if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
    if (changes.pivot && changes.position === undefined) {
      evaluator.evaluate(data, tracksFor(id), performance.now());
      data.position = new Vector3().fromArray(changes.pivot)
        .sub(new Vector3().fromArray(previous.pivot ?? [0, 0, 0]))
        .multiply(evaluator.scale).applyQuaternion(evaluator.rotation)
        .add(new Vector3().fromArray(data.position)).toArray();
      if (!data.position.every(Number.isFinite)) {
        throw new OperationError('INVALID_PARAMETERS', 'The resulting position must be finite.');
      }
    }
    await commit(new Map(objects).set(id, data), nextId, { type: 'scene.upsert', object: data }, signal);
    return data;
  });

  registry.registerDefinition(definitions.get, ({ id }) => lookup(id));
  registry.registerDefinition(definitions.list, () => [...objects.values()]);
  mutate(definitions.delete, async ({ id }, signal) => {
    lookup(id);
    const next = new Map(objects);
    next.delete(id);
    const nextCollections = new Map(collections);
    nextCollections.delete(id);
    const nextTracks = new Map(tracks);
    for (const track of tracksFor(id)) nextTracks.delete(track.id);
    await commit(next, nextId, { type: 'scene.delete', id }, signal, nextCollections, undefined, nextTracks);
    return { id, deleted: true };
  });
  mutate(definitions.clear, async (_, signal) => {
    const removed = objects.size;
    await commit(new Map(), nextId, { type: 'scene.clear' }, signal, new Map(), undefined, new Map());
    return { removed };
  });

  return {
    operations,
    *snapshot() {
      yield [{ type: 'scene.snapshot', objects: [...objects.values()],
        ...(tracks.size ? { animations: [...tracks.values()] } : {}) }];
      for (const [id, { rows }] of collections) {
        if (rows.size) yield [{ type: 'scene.instances', id }, packInstances(rows)];
      }
    },
    addPacked(id, bytes, signal) {
      return registry.dispatch({ requestId: randomUUID(), operation: packedOperation, params: { id, bytes } }, signal);
    },
    execute(operation, params, signal) {
      return registry.dispatch({ requestId: randomUUID(), operation, params }, signal);
    },
  };
}
