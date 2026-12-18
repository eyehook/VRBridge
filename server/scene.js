import { authoredHitContext } from '../client/hit-routing.js';
import { limits as mapLimits, queryLimits, frameLimits } from '../client/navigation-format.js';
import { validatePlane } from '../client/position.js';
import { navigationReferences, protectReferences, validateBindings, validateNavigationAction } from './navigation-bindings.js';
import { createRouter } from '../client/navigation-route.js';
import { verifyPayload } from './navigation-storage.js';
import { navigationOperations } from '../client/navigation-schema.js';
import { capture, checkLimit, digest, dimensions, refreshMaps, runBake, settingsOf } from './navigation.js';
import { actionNodes, conditionRefs, leaves, validateFlow } from '../client/conditions.js';
import { collectChanges } from './transaction.js';
import { assemblyOperations, assemblyValidation, registerAssemblies, restoreAssemblies } from './assemblies.js';
import { glbImportOperation, importGlb } from './glb-import.js';
import { captureGroup, dependencies, instantiateCapture, readCapture } from './assembly-capture.js';
import { planClone } from './scene-clone.js';
import { defaults, bindMaterial, resolveMaterial } from './materials.js';
import { descendants, deletionReport, relationships } from './relationships.js';
import { queryScene } from './scene-query.js';
import { validateRandomAction } from '../client/random-expression.js';
import { automaticDistance, defaultLocomotion } from '../client/api-schema.js';
import { initialStateValue, isStateAction, stateActionRefs, stateId, ownerFields, maxStoreKeys, stateDefinitions, validateStateAction, validateStateThreshold } from '../client/scene-state.js';
import { terrainBounds, terrainOperations } from '../client/terrain-schema.js';
import { checkTerrainAsset, readTerrainGrid, terrainMetadata } from './terrain.js';
import { join } from 'node:path';
import { createHeightfield } from '../client/heightfield.js';
import { actionSchema, triggerAction, uniqueControlInputs, behaviorCollections, behaviorLiveOperations, isPlayerAction, isTimerAction, matchedTargetIssue, targetsSavedTimer, usesMatchedTarget } from '../client/behavior-schema.js';
import { burstIssue, maxSceneParticleCapacity, particleControls, particleDefaults, particleIssue, particleStatsOperation } from '../client/particle-schema.js';
import { changeParent, entityMatrix, groupBounds, groupParentId, hierarchyIssue, invertFrame, orthogonalTransform, parentMatrix, worldMatrix } from './hierarchy.js';
import { validateAttachment, validatePlayerAction } from '../client/player-motion.js';
import { animationLayerSelection, createTransformEvaluator } from '../client/animation.js';
import { animationOperations, convertParentPath, maxAnimationTracks, registerAnimationOperations, restoreAnimations, restoreClipAssets, restorePaths, saveAnimations, savePaths } from './animation.js';
import { randomUUID } from 'node:crypto';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { inspectTransformOperation, geometryDefaults, geometryIssue, markOperation, parentSnapshotOperation, poseOperation, primitiveGeometrySchema, sceneOperations } from '../client/api-schema.js';
import { createRegistry, object as schemaObject, invalid, OperationError } from '../client/operations.js';
import { packInstances, transformBytes, unpackTransforms } from '../client/instance-format.js';
import { generateScatter, scatterCount, scatterGenerator } from './scatter.js';
import { packAnimations } from './animation-assets.js';
import { openSceneStorage } from './scene-storage.js';
import { applyBatchOperation, validateBatch, validateBatchOperation } from './scene-validation.js';
import { prepareInstance, selectInstances } from './instances.js';
import { readMeshBounds, readMeshMetadata } from './meshes.js';
import { loadSounds, soundOperations, uploadSound, deleteSound } from './sounds.js';
import { readTextureMetadata } from './textures.js';
import { checkAssetFile, meshDirectory, textureDirectory } from './scene-paths.js';
import { lightNeedsDirection, lightPatch, maxLights } from '../client/lighting-schema.js';

export async function openScene(limits, transport) {
  const { initial, save, readMap } = await openSceneStorage();
  const checks = new Map();
  async function check(kind, id, component, fallback, read) {
    if (!id) return null;
    const key = `${kind} ${id}`;
    if (!checks.has(key)) checks.set(key, Promise.resolve().then(() => read(id)));
    try {
      return await checks.get(key);
    } catch (error) {
      console.warn(`VRBridge startup: ${key} unavailable for ${component}. ${fallback} ${error.message}`);
      return null;
    }
  }
  async function checkMesh(id) {
    if (!await readMeshMetadata(id)) throw new Error('Mesh metadata is missing.');
    await checkAssetFile(join(meshDirectory, id, 'mesh.bin'));
  }
  async function checkTexture(id) {
    if (!await readTextureMetadata(id)) throw new Error('Texture metadata is missing.');
    await checkAssetFile(join(textureDirectory, id, 'image'));
  }
  for (const { id, material } of initial.materials ?? []) {
    await check('texture', material.textureId, id, 'Users will fall back to their base colors.', checkTexture);
  }
  for (const { id, meshId, material } of initial.objects) {
    await check('mesh', meshId, id, 'Geometry will be omitted.', checkMesh);
    await check('texture', material?.textureId, id, 'The base material will be used.', checkTexture);
  }
  await check('texture', initial.floor?.textureId, 'floor', 'The default floor appearance will be used.', checkTexture);
  await check('texture', initial.sky?.textureId, 'sky', 'The default sky will be used.', checkTexture);
  const terrainAsset = await check('terrain', initial.terrain?.terrainId, 'active terrain', 'The flat floor will be used.', checkTerrainAsset);
  const scene = createSceneState(limits, {
    initial, save, readMap, sounds: await loadSounds(), terrainAsset, publish: transport.publishScene, queryViewer: transport.execute,
    meshMetadata: readMeshMetadata, meshBounds: readMeshBounds, textureMetadata: readTextureMetadata,
  });
  // Only resolve paths after the manifest and content IDs have passed schema validation.
  const checked = new Set();
  for (const template of initial.assemblies ?? []) {
    if (!template.self) continue;
    for (const { kind, id } of dependencies(template)) {
      if (!['mesh', 'texture'].includes(kind) || checked.has(kind + id)) continue;
      try {
        await (kind === 'mesh' ? checkMesh : checkTexture)(id);
      } catch (error) {
        throw new Error(`Assembly ${template.name} requires ${kind} ${id}: ${error.message}`, { cause: error });
      }
      checked.add(kind + id);
    }
  }
  return scene;
}

const surfaceDefaults = { walkable: false, collidable: false };
const individual = type => type === 'mesh' || Object.hasOwn(geometryDefaults, type);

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

function normalizeLight(light) {
  if (light.kind !== 'directional') return light;
  if (lightNeedsDirection(light)) {
    throw new OperationError('INVALID_PARAMETERS', 'A directional light needs a nonzero direction.');
  }
  const length = Math.hypot(...light.direction);
  return { ...light, direction: light.direction.map(value => value / length) };
}

function removeOrphanedBehaviors(behaviors, objects, tracks) {
  const { timer } = behaviors;
  const anchorExists = anchor => anchor.ref !== 'entity' || objects.has(anchor.id);
  const volume = new Map([...behaviors.volume].filter(([, { definition }]) => anchorExists(definition.anchor) && (!definition.owner || anchorExists(definition.owner))));
  const trigger = new Map(behaviors.trigger);
  const physics = new Map([...behaviors.physics].filter(([, { definition }]) => objects.has(definition.target)));
  const pressable = new Map([...behaviors.pressable].filter(([, { definition }]) => objects.has(definition.target)));
  const motion = new Map([...behaviors.motion].filter(([, { definition }]) => objects.has(definition.target)));
  const control = new Map();
  for (const [id, row] of behaviors.control) {
    const { inputs, tracks: ids } = row.definition;
    if (inputs.every(input => input.thumbstick || pressable.has(input.pressable)) && ids.every(key => tracks.has(key))) {
      control.set(id, row);
    }
  }
  function hasTarget(action) {
    if (action.type === 'flow.if') return leaves([action]).every(hasTarget);
    const { type, target } = action;
    if (action.position && !anchorExists(action.position)) return false;
    if (action.position?.type === 'cast' && (!anchorExists(action.position.from) || !anchorExists(action.position.to))) return false;
    if (type === 'sound.play') return !action.anchor || anchorExists(action.anchor);
    if (['sound.stop', 'assembly.spawn', 'spawn.despawn'].includes(type)) return true;
    if (isTimerAction(type)) return !targetsSavedTimer(action) || timer.has(target);
    if (type === 'player.attach') return objects.has(action.targetId) &&
      (!action.suspendWithPlayer || tracks.has(action.suspendWithPlayer.animationId));
    if (isPlayerAction(type) || isStateAction(type) || usesMatchedTarget(action)) return true;
    if (type.startsWith('navigation.')) return true;
    if (type.startsWith('physics.')) return physics.has(target);
    if (type.startsWith('motion.')) return motion.has(target);
    if (type.startsWith('animation.')) return tracks.has(target) && (!action.from || tracks.has(action.from)) &&
      (!action.targets || action.targets.every(id => objects.has(id)));
    if (type.startsWith('volume.')) return volume.has(target);
    if (type === 'trigger.setEnabled') return trigger.has(target);
    return objects.has(target);
  }

  let changed = physics.size !== behaviors.physics.size || motion.size !== behaviors.motion.size || control.size !== behaviors.control.size || volume.size !== behaviors.volume.size || pressable.size !== behaviors.pressable.size;
  let removed;
  do {
    removed = false;
    for (const [id, row] of trigger) {
      const { source, actions } = row.definition;
      const targets = ['collision', 'spatial'].includes(source.type) ? source.targets.filter(target => anchorExists(target.anchor)) : [];
      const hasSource = source.cast ? anchorExists(source.cast.from) && anchorExists(source.cast.to) && (!source.cast.volume || volume.has(source.cast.volume))
        : source.type === 'lineOfSight' ? anchorExists(source.from) && anchorExists(source.to)
        : source.type === 'collision' ? motion.has(source.motion) && targets.length > 0
        : source.type === 'physics' ? physics.has(source.physics)
        : source.type === 'pressable' ? pressable.has(source.pressable)
        : source.type === 'timer' ? source.scope === 'temporary' || timer.has(source.timer)
          : source.type === 'animation' ? tracks.has(source.animation)
            : source.type !== 'spatial' || (volume.has(source.volume) && targets.length > 0);
      const exclude = source.exclude?.filter(key => volume.has(key));
      const remaining = actions.filter(hasTarget);
      if (!hasSource || !remaining.length) {
        trigger.delete(id);
        removed = true;
        changed = true;
      } else if (remaining.length !== actions.length || (source.targets && targets.length !== source.targets.length)
          || exclude?.length !== source.exclude?.length) {
        const nextSource = source.targets ? { ...source, targets } : exclude ? { ...source, exclude } : source;
        trigger.set(id, { ...row, definition: { ...row.definition, source: nextSource, actions: remaining } });
        changed = true;
      }
    }
    // Removing a trigger can invalidate another trigger's action.
  } while (removed);
  return changed ? { ...behaviors, physics, volume, trigger, pressable, control, motion } : behaviors;
}

export function createSceneState(limits, {
  initial, save: persist, readMap, publish: send, queryViewer, terrainAsset = null, meshMetadata, meshBounds = readMeshBounds, textureMetadata,
  validationTracks, sounds = new Map(),
}) {
  // Draft changes are combined before packing the whole transaction.
  const publish = validationTracks ? send : (message, binary) => send(packAnimations(message), binary);
  let { nextId, floor = null, floorVisible = true, viewDistance = null, fog = null, sky = null, terrain = null, locomotion = defaultLocomotion } = initial;
  function validateView(settings, asset) {
    const { fog, viewDistance, terrain } = settings;
    if (!fog) return;
    if (Math.fround(fog.startDistance) >= Math.fround(fog.endDistance)) {
      throw new OperationError('INVALID_PARAMETERS', 'Fog startDistance must be below endDistance at rendering precision.');
    }
    // Missing terrain is reported separately at startup. Its automatic range is unknown.
    if (viewDistance == null && terrain && !asset) return;
    const limit = viewDistance ?? automaticDistance(terrain && terrainBounds(asset.manifest, terrain.origin));
    if (fog.endDistance > limit) {
      throw new OperationError('INVALID_PARAMETERS', `Fog endDistance exceeds the viewing distance (${limit} m). Set viewDistance or shorten fog.`);
    }
  }
  validateView(initial, terrainAsset);
  let materials = new Map((initial.materials ?? []).map(row => [row.id, row]));
  let revision = randomUUID();
  let navigationMaps = initial.navigationMaps ?? [], clearEpoch = 0;
  async function save(data, signal) {
    await persist(data, signal);
    navigationMaps = (data.navigationMaps ?? []).map(row => {
      if (!row.bytes || !readMap) return row;
      const { bytes, ...record } = row;
      return record;
    });
    if (cachedRoute && !navigationMaps.includes(cachedRoute.row)) cachedRoute = undefined;
    revision = randomUUID();
  }
  let terrainSampler;
  let objects = new Map(initial.objects.map(object => [object.id, individual(object.type) ? { ...surfaceDefaults, ...object } : object]));
  let collections = initial.collections ?? new Map();
  let clipAssets = restoreClipAssets(initial.clipAssets ?? []);
  let paths = restorePaths(initial.paths ?? []);
  let tracks = validationTracks ?? restoreAnimations(initial.animations ?? [], initial.objects, paths);

  function animationPayload(rows, pathAssets = new Map()) {
    const animations = rows.map(track => {
      if (!track.pathId) return track;
      const { path, ...definition } = track;
      pathAssets.set(track.pathId, path);
      return definition;
    });
    return { animations, ...(pathAssets.size ? { paths: Object.fromEntries(pathAssets) } : {}) };
  }
  const evaluator = createTransformEvaluator();
  const tracksFor = id => [...tracks.values()].filter(track => track.targetId === id)
    .sort((a, b) => (a.layer?.order ?? 0) - (b.layer?.order ?? 0));
  let queue = Promise.resolve();
  const registry = createRegistry();
  const definitions = sceneOperations(limits);
  const assemblies = assemblyOperations(definitions);
  let templates = restoreAssemblies(initial.assemblies ?? [], assemblies);
  const cap = maximum => ({ type: 'integer', minimum: 1, maximum });
  const caps = schemaObject({ live: cap(32), perFrame: cap(4), perAssembly: cap(31) }, ['live', 'perFrame', 'perAssembly']);
  const getLimits = { name: 'spawn.getLimits', description: 'Read saved spawn budgets.', parameters: schemaObject({}), response: caps };
  const setLimits = { ...getLimits, name: 'spawn.setLimits', description: 'Replace saved spawn budgets.', parameters: caps };
  let { spawnLimits = { live: 32, perFrame: 4, perAssembly: 16 } } = initial;
  if (invalid(spawnLimits, caps)) throw new OperationError('INVALID_PARAMETERS', 'Invalid saved spawn limits.');
  const operations = [getLimits, setLimits, ...Object.values(assemblies), ...Object.values(definitions), terrainOperations.height, ...animationOperations, inspectTransformOperation, ...Object.values(particleControls), particleStatsOperation];
  const behaviorKinds = [...Object.keys(behaviorCollections), 'state'];
  const emptyBehaviors = () => Object.fromEntries(behaviorKinds.map(kind => [kind, new Map()]));
  let behaviors = Object.fromEntries(behaviorKinds.map(kind =>
    [kind, new Map((initial.behaviors?.[kind] ?? []).map(row => [kind === 'state' ? stateId(row.id, row.owner) : row.id, row]))]));
  validateStores(behaviors.state, objects);
  for (const kind of Object.keys(behaviorCollections)) {
    for (const [id, row] of behaviors[kind]) {
      try {
        const definition = validateBehavior(kind, id, row.definition);
        if (definition !== row.definition) behaviors[kind].set(id, { id, definition });
      } catch (error) {
        throw new Error(`Invalid saved ${kind} ${id}: ${error.message}`, { cause: error });
      }
    }
  }
  validateBindings(objects, tracks, behaviors, navigationMaps);
  // Templates are replaced as a whole. Reuse their validated local data across
  // edits, but always check references against the proposed scene before saving.
  const captures = new WeakMap();
  function captureData(template, routes) {
    let entry = captures.get(template);
    if (!entry || entry.routes !== routes) {
      const local = readCapture(template, routes);
      validateStores(local.behaviors.state, local.objects);
      entry = { routes, local, refs: dependencies(template) };
      captures.set(template, entry);
    }
    return entry;
  }
  function validateCaptures(library, entities, animations, definitions, assets, routes) {
    for (const template of library.values()) {
      if (!template.self) continue;
      const { local, refs } = captureData(template, routes);
      const combined = Object.fromEntries(behaviorKinds.map(kind =>
        [kind, new Map([...definitions[kind], ...local.behaviors[kind]])]));
      const targets = new Map([...entities, ...local.objects]);
      const available = new Map([...animations, ...local.tracks]);
      for (const { kind, id, owner } of refs) {
        const catalog = { assembly: library, clip: assets, path: routes, sound: sounds, entity: entities, animation: animations }[kind] ?? definitions[kind];
        if (kind === 'mesh' || kind === 'texture') continue;
        if (!catalog?.has(kind === 'state' ? stateId(id, owner) : id)) {
          throw new OperationError('INVALID_PARAMETERS', `Assembly ${template.name} requires ${kind} ${id}.`);
        }
      }
      for (const kind of Object.keys(behaviorCollections)) {
        for (const { id, definition } of local.behaviors[kind].values()) {
          validateBehavior(kind, id, definition, available, combined, targets);
        }
      }
    }
  }
  validateCaptures(templates, objects, tracks, behaviors, clipAssets, paths);
  function spawnLibrary() {
    const assemblies = [...templates.values()].map(template => {
      if (template.self) {
        const { local, refs } = captureData(template, paths);
        return { ...template, refs, animations: [...local.tracks.values()] };
      }
      const nodes = template.nodes.map(({ key, parent, type, geometry, ...fields }) => prepare(fields, {
        id: key, type, visible: true, position: [0, 0, 0], rotation: [0, 0, 0, 1],
        ...(parent && { parent: { kind: 'group', id: parent, orientationInheritance: 'full' } }),
        ...(type === 'group' ? { scale: 1, label: key } : { ...surfaceDefaults, scale: [1, 1, 1],
          geometry: { ...geometryDefaults[type], ...geometry }, material: defaults }),
      }));
      return { id: template.id, revision: template.revision, nodes, animations: [], behaviors: {} };
    });
    return { assemblies, spawnLimits };
  }
  const serializeBehaviors = (definitions = behaviors) => Object.fromEntries(
    behaviorKinds.map(kind => [kind, [...definitions[kind].values()]]));
  const particleSession = randomUUID();
  const particlePlayback = new Map();

  function lookup(id, entities = objects) {
    const object = entities.get(id);
    if (!object) throw new OperationError('OBJECT_NOT_FOUND', 'No managed object has that ID. Use scene.list to find IDs.');
    return object;
  }

  function reference(value) {
    return objects.get(value) ?? [...objects.values()].find(object => object.type === 'group' && object.label === value) ?? lookup(value);
  }

  function groupReference(value) {
    const group = reference(value);
    if (group.type !== 'group') throw new OperationError('INVALID_PARAMETERS', 'The reference must identify a group.');
    return group;
  }

  const childrenOf = id => [...objects.values()].filter(child => groupParentId(child) === id);
  const noTracks = () => [];
  const world = (object, context, animated = true, entities = objects) =>
    worldMatrix(object, entities, evaluator, animated ? tracksFor : noTracks, context.now,
      animated || !context.snapshot ? context.snapshot : { ...context.snapshot, pressableOffsets: undefined });
  const frameFor = (parent, context) => parentMatrix(parent, id => world(lookup(id), context),
    id => lookup(id).pivot, context.snapshot);

  function canonicalParent(parent) {
    if (!parent) return undefined;
    return {
      ...(parent.kind === 'group' ? { kind: 'group', id: groupReference(parent.id).id }
        : { kind: 'reference', reference: parent.reference }),
      orientationInheritance: parent.orientationInheritance ?? 'full',
    };
  }

  function referenceParent(parent) {
    while (parent?.kind === 'group') parent = lookup(parent.id).parent;
    return parent?.reference;
  }

  async function evaluation(parents, signal, allowUnavailable = false, withPressables = false) {
    const needsPose = parents.some(referenceParent);
    const needsYaw = parents.some(parent => {
      while (parent?.kind === 'group') {
        if (parent.orientationInheritance === 'yaw') return true;
        parent = lookup(parent.id).parent;
      }
      return false;
    });
    if (needsPose || needsYaw || withPressables) {
      const reply = await queryViewer(parentSnapshotOperation.name, {}, signal);
      if (reply.success && !invalid(reply.result, parentSnapshotOperation.response)) {
        const { timestamp, animationTime, groupHeadings, pressableOffsets = [], ...poses } = reply.result;
        return { now: animationTime,
          snapshot: { ...poses, timestamp, groupHeadings: new Map(groupHeadings.map(({ id, angle }) => [id, angle])),
            pressableOffsets: withPressables ? new Map(pressableOffsets.map(({ id, offset }) => [id, offset])) : undefined } };
      }
      if (needsPose && !allowUnavailable) {
        throw new OperationError(reply.success ? 'INVALID_RESPONSE' : reply.error.code,
          reply.success ? 'The viewer returned an invalid parenting snapshot.' : reply.error.message);
      }
    }
    return { now: performance.now() };
  }

  function checkedEntity(entity) {
    const issue = invalid(entity, definitions.get.response);
    if (issue) throw new OperationError('INVALID_PARAMETERS', 'The resulting transform exceeds the supported limits.');
    return entity;
  }

  function checkHierarchy(next) {
    const issue = hierarchyIssue(next);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
  }

  function selectRoots(references) {
    const children = references.map(reference);
    if (new Set(children.map(child => child.id)).size !== children.length ||
        children.some(child => child.parent)) {
      throw new OperationError('INVALID_PARAMETERS', 'Specify distinct root entities. Use parent.set for existing children.');
    }
    return children;
  }

  function placeChildren(next, children, parent, frame, context) {
    const animations = [];
    const changed = children.map(child => {
      const previousParent = frameFor(child.parent, context);
      const childTracks = tracksFor(child.id);
      const transformTracks = childTracks.filter(track => !track.path && !track.translation);
      const previous = previousParent.clone().multiply(entityMatrix(child, evaluator, transformTracks, context.now));
      const moved = checkedEntity(changeParent(child, parent, previous, frame, evaluator, transformTracks, context.now));
      next.set(child.id, moved);
      for (const track of childTracks) {
        const converted = convertParentPath(track, previousParent, frame);
        if (converted !== track) animations.push(converted);
      }
      return moved;
    });
    return { changed, animations };
  }

  async function placementContext(target, parent, signal) {
    let targetParent;
    if (target.ref === 'entity') targetParent = reference(target.id).parent;
    if (target.ref === 'player') targetParent = { kind: 'reference', reference: 'player' };
    return evaluation([parent, targetParent], signal);
  }

  async function prepareCreation(data, changes, signal) {
    if (changes.parent) data.parent = canonicalParent(changes.parent);
    if (changes.position && !Array.isArray(changes.position)) {
      const context = await placementContext(changes.position, data.parent, signal);
      const position = await resolve(changes.position, signal, context);
      data.position = new Vector3().fromArray(position).applyMatrix4(invertFrame(frameFor(data.parent, context))).toArray();
    }
  }

  async function commitHierarchy(next, counter, changed, deleted, signal, animations = []) {
    checkHierarchy(next);
    const ids = new Set(deleted);
    const nextCollections = deleted.length
      ? new Map([...collections].filter(([id]) => !ids.has(id))) : collections;
    const nextTracks = deleted.length || animations.length
      ? new Map([...tracks].filter(([, track]) => !ids.has(track.targetId))) : tracks;
    for (const track of animations) nextTracks.set(track.id, track);
    await commit(next, counter, { type: 'scene.hierarchy', objects: changed, deleted, animations }, signal,
      { collections: nextCollections, tracks: nextTracks });
  }

  mutate(definitions.createGroup, async ({ children: values = [], ...changes }, signal) => {
    if (objects.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
    const children = selectRoots(values);
    const counter = nextId + 1;
    const data = prepare(changes, {
      id: `object-${counter}`, type: 'group', position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1, visible: true,
    });
    await prepareCreation(data, changes, signal);
    const context = children.length ? await evaluation([data.parent], signal) : { now: performance.now() };
    if (!changes.position && children.length) {
      const bounds = await groupBounds(children, objects, collections, child => world(child, context), meshBounds, signal);
      data.position = bounds.getCenter(new Vector3()).applyMatrix4(invertFrame(frameFor(data.parent, context))).toArray();
    }
    checkedEntity(data);
    const next = new Map(objects).set(data.id, data);
    const parent = { kind: 'group', id: data.id, orientationInheritance: 'full' };
    const { changed, animations } = children.length
      ? placeChildren(next, children, parent, world(data, context, true, next), context)
      : { changed: [], animations: [] };
    await commitHierarchy(next, counter, [data, ...changed], [], signal, animations);
    return data;
  });

  registry.registerDefinition(definitions.getGroup, ({ id: value }) => {
    const group = groupReference(value);
    return { group, children: childrenOf(group.id).map(child => child.id) };
  });

  mutate(definitions.setParent, async ({ parent: input, children: values, localTransform, preserve }, signal) => {
    const parent = canonicalParent(input);
    const children = values.map(reference);
    if (new Set(children.map(child => child.id)).size !== children.length || (localTransform && preserve === 'world')) {
      throw new OperationError('INVALID_PARAMETERS', 'Use distinct children and omit preserve:world with localTransform.');
    }
    const next = new Map(objects);
    const local = localTransform || preserve === 'local';
    let changed = children.map(child => {
      const updated = prepare(localTransform ?? {}, child);
      if (parent) updated.parent = parent;
      else delete updated.parent;
      next.set(child.id, checkedEntity(updated));
      return updated;
    });
    checkHierarchy(next);
    let animations;
    if (!local) {
      const context = await evaluation([parent, ...children.map(child => child.parent)], signal);
      ({ changed, animations } = placeChildren(next, children, parent, frameFor(parent, context), context));
    }
    await commitHierarchy(next, nextId, changed, [], signal, animations);
    return changed;
  });

  async function detach(children, group, signal) {
    const next = new Map(objects);
    const context = await evaluation(children.map(child => child.parent), signal);
    const { changed, animations } = placeChildren(next, children, undefined, new Matrix4(), context);
    if (group) next.delete(group.id);
    await commitHierarchy(next, nextId, changed, group ? [group.id] : [], signal, animations);
    return changed;
  }

  mutate(definitions.ungroup, async ({ id: value }, signal) => {
    const group = groupReference(value);
    const children = await detach(childrenOf(group.id), group, signal);
    return { id: group.id, children: children.map(child => child.id) };
  });

  function lookupCollection(id) {
    lookup(id);
    const collection = collections.get(id);
    if (!collection) throw new OperationError('OBJECT_NOT_FOUND', 'That object is not an instance collection.');
    return collection;
  }

  function lookupExplicitCollection(id) {
    const collection = lookupCollection(id);
    if (collection.recipe) throw new OperationError('INVALID_PARAMETERS', 'Change generated instances with instances.replace.');
    return collection;
  }

  async function resolve(target, signal, sampledContext) {
    const offset = new Vector3().fromArray(target.offset ?? [0, 0, 0]);
    if (target.ref === 'entity') {
      const entity = reference(target.id);
      const context = sampledContext ?? await evaluation([entity.parent], signal);
      const matrix = world(entity, context);
      const pivot = new Vector3().fromArray(entity.pivot ?? [0, 0, 0]).applyMatrix4(matrix);
      return offset.applyQuaternion(orthogonalTransform(matrix).rotation).add(pivot).toArray();
    }
    if (target.ref === 'player') {
      const parent = { kind: 'reference', reference: 'player', orientationInheritance: 'full' };
      const context = sampledContext ?? await evaluation([parent], signal);
      return offset.applyMatrix4(frameFor(parent, context)).toArray();
    }
    const operation = target.ref === 'markedPosition' ? markOperation : poseOperation;
    const reply = await queryViewer(operation.name, {}, signal);
    if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
    if (invalid(reply.result, operation.response)) {
      throw new OperationError('INVALID_RESPONSE', 'The viewer returned invalid tracking data.');
    }
    const pose = operation === markOperation ? reply.result : reply.result[target.ref];
    if (!pose.available) {
      if (operation === markOperation) throw new OperationError('MARK_UNAVAILABLE', 'No spatial mark has been confirmed.');
      throw new OperationError('TRACKING_UNAVAILABLE', `${target.ref} tracking is unavailable.`);
    }
    if (pose.orientation) offset.applyQuaternion(new Quaternion().fromArray(pose.orientation));
    const result = offset.add(new Vector3().fromArray(pose.position)).toArray();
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

  function sharedMaterial(id) {
    const row = materials.get(id);
    if (!row) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown material ID.');
    return row;
  }
  async function editMaterial({ id, name, material, inline }, signal, remove = false) {
    const previous = id !== undefined ? sharedMaterial(id) : undefined;
    id ??= 'material-' + randomUUID();
    const library = new Map(materials);
    const row = { ...previous, id, ...(name !== undefined ? { name } : {}),
      material: resolveMaterial(previous?.material ?? defaults, material) };
    if (remove) library.delete(id);
    else {
      await validateAssets(row, previous);
      library.set(id, row);
    }
    const next = new Map(objects);
    const changes = [];
    for (const original of objects.values()) {
      if (original.materialId !== id) continue;
      if (remove && !inline) throw new OperationError('INVALID_PARAMETERS', 'Material in use. Supply inline:true to detach users.');
      const object = bindMaterial({ ...original }, remove ? { materialId: null } : {}, library);
      await validateAssets(object, original);
      next.set(object.id, object);
      changes.push({ type: 'scene.upsert', object });
    }
    await commit(next, nextId, changes.length ? { type: 'scene.transaction', changes } : null,
      signal, { materials: library });
    return remove ? { id, detached: changes.map(change => change.object.id) } : row;
  }
  mutate(definitions.createMaterial, editMaterial);
  mutate(definitions.updateMaterial, editMaterial);
  mutate(definitions.deleteMaterial, (params, signal) => editMaterial(params, signal, true));
  registry.registerDefinition(definitions.getMaterial, ({ id }) => sharedMaterial(id));
  registry.registerDefinition(definitions.listMaterials, () => [...materials.values()]);

  async function commit(nextObjects, nextCounter, change, signal, options = {}) {
    const { collections: nextCollections = collections, binary, tracks: nextTracks = tracks,
      paths: nextPaths = paths, behaviors: authoredBehaviors = behaviors, settings = environment() } = options;
    signal?.throwIfAborted();
    if (nextTracks.size > maxAnimationTracks) throw new OperationError('INVALID_PARAMETERS', 'The scene animation track limit has been reached.');
    const cleared = change?.type === 'scene.clear';
    const hasDeletion = nextObjects.size < objects.size || nextTracks.size < tracks.size;
    const nextBehaviors = cleared ? emptyBehaviors()
      : hasDeletion && !options.behaviors ? removeOrphanedBehaviors(authoredBehaviors, nextObjects, nextTracks) : authoredBehaviors;
    if (!cleared && nextObjects.size < objects.size) {
      const removed = new Set([...objects.keys()].filter(id => !nextObjects.has(id)));
      protectReferences(behaviors, removed, 'entity');
      const [link] = stateBlockers(behaviors, removed);
      if (link) throw new OperationError('INVALID_PARAMETERS', 'Remove ' + link.kind + ' ' + link.id + ' before removing its state owner.');
    }
    for (const { id, definition } of nextBehaviors.physics.values()) {
      validateBody(id, definition, nextTracks, nextBehaviors, nextObjects);
    }
    validateBindings(nextObjects, nextTracks, nextBehaviors, options.navigationMaps ?? navigationMaps, { objects, behaviors });
    // Reparenting, scale edits and control bindings can invalidate existing seats.
    for (const { definition } of nextBehaviors.trigger.values()) {
      for (const action of leaves(definition.actions)) {
        if (action.type.startsWith('entity.') || action.type.startsWith('physics.')) validatePosition(action, nextObjects, nextTracks, nextBehaviors);
        if (action.type === 'player.attach') checkSeat(action, nextObjects, nextTracks, nextBehaviors);
      }
    }
    const savedBehaviors = serializeBehaviors(nextBehaviors);
    const { floor: nextFloor, floorVisible: nextFloorVisible, sky: nextSky, terrain: nextTerrain } = settings;
    const nextClipAssets = cleared ? new Map() : options.clipAssets ?? clipAssets;
    const nextTemplates = cleared ? new Map() : options.templates ?? templates;
    const nextLimits = options.spawnLimits ?? spawnLimits;
    for (const { definition } of nextBehaviors.trigger.values()) {
      for (const action of leaves(definition.actions)) {
        if (action.type === 'assembly.spawn') checkSpawn(action, nextTemplates);
      }
    }
    validateCaptures(nextTemplates, nextObjects, nextTracks, nextBehaviors, nextClipAssets, nextPaths);
    const nextMaterials = cleared ? new Map() : options.materials ?? materials;
    const nextLocomotion = change?.type === 'scene.locomotion' ? change.locomotion : locomotion;
    const previousMaps = navigationMaps;
    const maps = cleared ? [] : options.navigationMaps ?? (validationTracks ? navigationMaps :
      await refreshMaps(navigationMaps, { objects: nextObjects, animations: [...nextTracks.values()],
        behaviors: savedBehaviors, terrain: nextTerrain }));
    await save({ navigationMaps: maps, materials: [...nextMaterials.values()], objects: [...nextObjects.values()], nextId: nextCounter, collections: nextCollections,
      animations: saveAnimations(nextTracks), clipAssets: [...nextClipAssets.values()], assemblies: [...nextTemplates.values()], spawnLimits: nextLimits, paths: savePaths(nextPaths), behaviors: savedBehaviors, floor: nextFloor, floorVisible: nextFloorVisible, sky: nextSky, terrain: nextTerrain, viewDistance: settings.viewDistance, fog: settings.fog, locomotion: nextLocomotion }, signal);
    if (cleared) change.clearEpoch = ++clearEpoch;
    if (!validationTracks && !cleared && maps !== previousMaps) {
      if (!change) change = mapChange();
      else if (change.type === 'scene.transaction') change.changes.push(mapChange());
      else if (binary) publish(mapChange());
      else change = { type: 'scene.transaction', changes: [change, mapChange()] };
    }
    materials = nextMaterials;
    const libraryChanged = templates !== nextTemplates || spawnLimits !== nextLimits;
    templates = nextTemplates;
    spawnLimits = nextLimits;
    clipAssets = nextClipAssets;
    locomotion = nextLocomotion;
    terrain = nextTerrain;
    if ('terrainAsset' in settings) {
      terrainAsset = settings.terrainAsset;
      if (terrainSampler?.key !== terrainSamplerKey(terrain)) terrainSampler = undefined;
    }
    floor = nextFloor;
    viewDistance = settings.viewDistance;
    fog = settings.fog;
    floorVisible = nextFloorVisible;
    sky = nextSky;
    const behaviorsChanged = nextBehaviors !== behaviors;
    behaviors = nextBehaviors;
    for (const id of particlePlayback.keys()) if (!nextObjects.has(id)) particlePlayback.delete(id);
    objects = nextObjects;
    nextId = nextCounter;
    collections = nextCollections;
    tracks = nextTracks;
    paths = nextPaths;
    if (libraryChanged && !cleared) publish({ type: 'scene.assemblies', ...spawnLibrary() });
    if (behaviorsChanged && !cleared) {
      const update = { type: 'scene.behaviors', behaviors: savedBehaviors, ...(options.edited ? { edited: options.edited } : {}) };
      if (change?.type === 'scene.transaction') change.changes.push(update);
      else if (change) change = { type: 'scene.transaction', changes: [update, change] };
      else publish(update);
    }
    if (change) publish(change.type === 'scene.transaction' ? { ...change, revision } : change, binary);
  }

  function enqueue(task) {
    const pending = queue.then(task);
    queue = pending.catch(() => {});
    return pending;
  }

  function mutate(definition, handler) {
    registry.registerDefinition(definition, (params, signal) => enqueue(() => {
      signal?.throwIfAborted();
      return handler(params, signal);
    }));
  }

  const summaries = () => navigationMaps.map(row => row.summary);
  const mapSnapshot = () => ({
    navigationMaps: summaries(),
    navigationAssets: navigationMaps.filter(row => row.summary.fresh).map(({ summary, checksum, fingerprint }) =>
      ({ mapId: summary.mapId, checksum, fingerprint })),
    navigationBlockers: navigationMaps.find(row => row.summary.fresh)?.inputs.blockers ?? [],
    bakedGeometry: [...new Set(navigationMaps.flatMap(row => row.summary.fresh ? row.inputs.entities : []))],
    bakedSupport: [...new Set(navigationMaps.flatMap(row => row.summary.fresh ? row.inputs.support : []))],
  });
  const mapChange = () => ({ type: 'scene.navigationMaps', ...mapSnapshot() });
  function findMap(id) {
    const row = navigationMaps.find(row => row.summary.mapId === id);
    if (!row) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation map. Use navigation.listMaps.');
    return row;
  }

  let cachedRoute;
  function freshMap(mapId) {
    const row = findMap(mapId);
    if (!row.summary.fresh) throw new OperationError('NAVIGATION_STALE',
      'Map ' + mapId + ' requires a rebake: ' + row.summary.staleReason);
    return row;
  }

  async function mapBytes(row, signal) {
    try {
      const bytes = row.bytes ?? await readMap(row, signal);
      if (!navigationMaps.includes(row) || bytes.length !== row.summary.byteLength || digest(bytes) !== row.checksum) {
        throw new Error('Map changed or failed checksum verification.');
      }
      return bytes;
    } catch (error) {
      signal?.throwIfAborted();
      throw new OperationError('NAVIGATION_UNAVAILABLE', 'Unable to read navigation map. Reload or rebake. ' + error.message);
    }
  }

  if (!validationTracks) {
    operations.push(...Object.values(navigationOperations));
    registry.registerDefinition(navigationOperations.find, async (params, signal) => {
      const row = freshMap(params.mapId);
      const bytes = await mapBytes(row, signal);
      if (cachedRoute?.row !== row) {
        try {
          cachedRoute = { row, router: createRouter(row.summary, verifyPayload(row, bytes)) };
        } catch (error) {
          throw new OperationError('NAVIGATION_UNAVAILABLE', 'Invalid map. Rebake before querying. ' + error.message);
        }
      }
      return cachedRoute.router.find(params);
    });
    registry.registerDefinition(navigationOperations.debug, async (params, signal) => {
      const row = params.enabled && freshMap(params.mapId);
      if (!queryViewer) throw new OperationError('DISCONNECTED', 'Connect a viewer to display navigation.');
      const reply = await queryViewer(navigationOperations.debug.name, params, signal);
      if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
      if (invalid(reply.result, navigationOperations.debug.response) || reply.result.enabled !== params.enabled ||
          (row && (reply.result.mapId !== params.mapId || reply.result.generation !== row.summary.generation ||
            !navigationMaps.includes(row)))) throw new OperationError('INVALID_RESPONSE', 'Viewer map state differs. Retry after sync.');
      return reply.result;
    });
    registry.registerDefinition(navigationOperations.list, summaries);
    registry.registerDefinition(navigationOperations.get, ({ mapId }) => findMap(mapId).summary);
    mutate(navigationOperations.delete, async ({ mapId }, signal) => {
      const row = findMap(mapId);
      protectReferences(behaviors, new Set([mapId]), 'navigationMap');
      const maps = navigationMaps.filter(item => item !== row);
      await commit(objects, nextId, null, signal, { navigationMaps: maps });
      return { mapId };
    });

    let baking = false;
    registry.registerDefinition(navigationOperations.bake, async (params, signal) => {
      dimensions(params);
      if (baking) throw new OperationError('BUSY', 'Another navigation bake is running.');
      const previous = params.mapId ? findMap(params.mapId) : null;
      if (!previous) checkLimit('maps', navigationMaps.length + 1);
      const settings = structuredClone(settingsOf(params));
      const sourceRevision = revision, epoch = clearEpoch;
      const { objects: entities, animations, behaviors: definitions, terrain: selection } = authoredGeometry();
      const snapshot = structuredClone({ objects: entities, animations, behaviors: definitions, terrain: selection });
      baking = true;
      try {
        let input;
        try {
          input = await capture(snapshot, settings);
        } catch (error) {
          throw new OperationError('NAVIGATION_UNAVAILABLE', error.message);
        }
        const { bytes, checksum, counts } = await runBake({ ...input, settings }, signal);
        return await enqueue(async () => {
          signal?.throwIfAborted();
          const summary = { ...settings, mapId: params.mapId ?? 'navigation-map-' + randomUUID(),
            generation: (previous?.summary.generation ?? 0) + 1, sourceRevision,
            fresh: true, staleReason: null, ...counts };
          const row = { summary, bytes, checksum, file: 'map-' + randomUUID() + '.json',
            inputs: input.inputs, fingerprint: input.fingerprint };
          const [checked] = await refreshMaps([row], authoredGeometry());
          if (!checked.summary.fresh || (previous && !navigationMaps.includes(previous)) || clearEpoch !== epoch) {
            throw new OperationError('NAVIGATION_CONFLICT', 'Scene inputs or map changed during bake. Retry with the current scene.');
          }
          const maps = previous ? navigationMaps.map(item => item === previous ? row : item) : [...navigationMaps, row];
          try {
            await commit(objects, nextId, null, signal, { navigationMaps: maps });
          } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof OperationError) throw error;
            throw new OperationError('EXECUTION_FAILED', 'Could not publish the navigation map. Check scene storage. ' + error.message);
          }
          return summary;
        });
      } finally {
        baking = false;
      }
    });
  }

  if (!validationTracks) {
    operations.push(...Object.values(soundOperations));
    const publishSounds = () => publish({ type: 'scene.sounds', sounds: [...sounds.keys()] });
    registry.registerDefinition(soundOperations.list, () => [...sounds.values()].sort((a, b) => a.name.localeCompare(b.name)));
    mutate(soundOperations.upload, async (params, signal) => {
      const row = await uploadSound(sounds, params, signal);
      sounds.set(row.soundId, row);
      publishSounds();
      return row;
    });
    mutate(soundOperations.delete, async ({ soundId }) => {
      if (!sounds.has(soundId)) throw new OperationError('SOUND_NOT_FOUND', 'Unknown sound ID.');
      for (const { id, definition } of behaviors.trigger.values()) {
        if (leaves(definition.actions).some(a => a.soundId === soundId)) {
          throw new OperationError('SOUND_IN_USE', 'Remove the sound reference from trigger ' + id + ' first.');
        }
      }
      for (const template of templates.values()) {
        if (dependencies(template).some(ref => ref.kind === 'sound' && ref.id === soundId)) {
          throw new OperationError('SOUND_IN_USE', 'Sound is required by assembly ' + template.name);
        }
      }
      await deleteSound(soundId);
      sounds.delete(soundId);
      publishSounds();
      return { soundId };
    });
  }

  const stateOps = stateDefinitions.operations;
  operations.push(...Object.values(stateOps));

  function writeState(key, row, signal) {
    const state = new Map(behaviors.state);
    if (row) {
      state.set(key, row);
      validateStores(state, objects);
    } else state.delete(key);
    return commit(objects, nextId, null, signal, { behaviors: { ...behaviors, state } });
  }

  function checkOwner(owner, entities = objects) {
    if (owner && lookup(owner.id, entities).type !== 'group') {
      throw new OperationError('INVALID_PARAMETERS', 'Owner must identify a saved group.');
    }
  }

  function validateStores(rows, entities) {
    const counts = new Map();
    if (rows.size > stateDefinitions.list.maxItems) throw new OperationError('OBJECT_LIMIT', 'Too many state definitions.');
    for (const { owner } of rows.values()) {
      checkOwner(owner, entities);
      const count = (counts.get(owner?.id) ?? 0) + 1;
      if (count > maxStoreKeys) throw new OperationError('OBJECT_LIMIT', `A state store can have at most ${maxStoreKeys} keys.`);
      counts.set(owner?.id, count);
    }
  }

  function stateBlockers(definitions, removed) {
    const links = [];
    for (const { id, owner } of definitions.state.values()) {
      if (owner && removed.has(owner.id)) links.push({ kind: 'state', id, owner, field: 'owner.id' });
    }
    for (const { id, definition } of definitions.trigger.values()) {
      if (leaves(definition.actions).some(a => a.type === 'state.resetAll' && removed.has(a.owner?.id))) {
        links.push({ kind: 'trigger', id, field: 'state.resetAll.owner' });
      }
    }
    return links;
  }

  mutate(stateOps.create, async (params, signal) => {
    const { key, initial, owner } = params;
    const id = stateId(key, owner);
    if (behaviors.state.has(id)) throw new OperationError('INVALID_PARAMETERS', 'State key already declared in this store.');
    await writeState(id, { id: key, ...ownerFields(owner), generation: randomUUID(), definition: { initial } }, signal);
    return params;
  });
  mutate(stateOps.update, async (params, signal) => {
    const { key, initial, owner } = params;
    if (typeof initial !== typeof initialStateValue(behaviors.state, key, owner)) {
      throw new OperationError('INVALID_PARAMETERS', 'The initial value must keep the declared state type.');
    }
    const id = stateId(key, owner);
    await writeState(id, { ...behaviors.state.get(id), definition: { initial } }, signal);
    return params;
  });
  mutate(stateOps.delete, async (params, signal) => {
    const { key, owner } = params;
    initialStateValue(behaviors.state, key, owner);
    const [link] = relationships(current()).inspect('state', key, owner).inbound;
    if (link) throw new OperationError('INVALID_PARAMETERS', 'State key is referenced by trigger ' + link.from.id + '. Edit or delete the trigger first.');
    await writeState(stateId(key, owner), null, signal);
    return params;
  });
  registry.registerDefinition(stateOps.get, ({ key, owner }) =>
    ({ key, ...ownerFields(owner), initial: initialStateValue(behaviors.state, key, owner) }));
  registry.registerDefinition(stateOps.list, ({ owner }) => {
    checkOwner(owner);
    return [...behaviors.state.values()].filter(row => row.owner?.id === owner?.id)
      .map(({ id, definition }) => ({ key: id, ...ownerFields(owner), initial: definition.initial }));
  });

  // Restoration and dry runs use the same resolved relationships as live edits.
  function checkSeat(action, entities, animations, definitions) {
    validateAttachment(action, id => entities.get(id), animations);
    const drive = action.suspendWithPlayer?.animationId;
    for (const { definition } of definitions.control.values()) {
      if (definition.playerPosition || definition.tracks.includes(drive)) {
        throw new OperationError('INVALID_PARAMETERS', 'Remove the control binding on the player or suspended animation first.');
      }
    }
  }

  function resolveSeat(action) {
    if (action.type === 'flow.if') return { ...action, then: action.then.map(resolveSeat),
      ...(action.else && { else: action.else.map(resolveSeat) }) };
    return action.type === 'player.attach' ? { ...action, targetId: reference(action.targetId).id } : action;
  }

  function validatePoint(point, entities) {
    if (!point) return;
    if (point.ref === 'entity') lookup(point.id, entities);
    validatePlane(point);
    if (point.type === 'cast') {
      validatePoint(point.from, entities);
      validatePoint(point.to, entities);
    }
  }

  function validatePosition(action, entities, availableTracks, definitions) {
    if (action.type.startsWith('physics.')) {
      if (definitions.physics.get(action.target)?.definition.body !== 'dynamic') {
        throw new OperationError('INVALID_PARAMETERS', 'Physics actions require a dynamic physics ID.');
      }
      checkRotation(action.rotation);
      return;
    }
    validatePoint(action.destination ?? action.position, entities);
    if (!['entity.setPosition', 'entity.resetPosition', 'entity.setSegment'].includes(action.type)) return;
    const id = action.target;
    const entity = lookup(id, entities);
    if (action.type === 'entity.setSegment' && (entity.type !== 'box' || entity.parent ||
        entity.pivot?.some(value => value !== 0) || entity.collidable || entity.walkable)) {
      throw new OperationError('INVALID_PARAMETERS', 'A segment requires a root box with a centered pivot and no collision or walkable support.');
    }
    const owned = [...definitions.physics.values()].some(({ definition: d }) => {
      if (d.body === 'kinematic') return false;
      for (let node = entities.get(d.target); node; node = entities.get(node.parent?.id)) {
        if (node.id === id) return true;
      }
      return false;
    }) ||
      [...availableTracks.values()].some(t => t.targetId === id && t.property === 'position') ||
      [...definitions.navigation.values()].some(row => row.definition.groupId === id) ||
      ['motion', 'pressable'].some(kind => [...definitions[kind].values()].some(row => row.definition.target === id));
    if (owned) throw new OperationError('POSITION_OWNED', 'Remove the position driver on ' + id + ' first.');
  }

  function checkSpawn(action, library = templates) {
    if (!library.has(action.target)) throw new OperationError('ASSEMBLY_NOT_FOUND', 'Use an existing assembly ID.');
    if (action.rotation) prepare(action, {});
    if (action.scale > limits.maxScale) throw new OperationError('INVALID_PARAMETERS', 'Spawn scale exceeds maxScale.');
  }

  function validateActions(actions, id, availableTracks, definitions, entities, match) {
    const context = authoredHitContext((key, owner) => initialStateValue(definitions.state, key, owner), match);
    for (const action of leaves(actions)) {
      validateRandomAction(action);
      validatePosition(action, entities, availableTracks, definitions);
      if (action.type.startsWith('physics.')) continue;
      if (action.type === 'spawn.despawn') continue;
      if (action.type === 'assembly.spawn') {
        checkSpawn(action);
        continue;
      }
      if (action.type === 'sound.stop') continue;
      if (action.type === 'sound.play') {
        if (!sounds.has(action.soundId)) throw new OperationError('SOUND_NOT_FOUND', 'Use a soundId from sound.list.');
        if (action.anchor?.ref === 'entity') lookup(action.anchor.id, entities);
        continue;
      }
      if (action.type.startsWith('navigation.')) {
        validateNavigationAction(action, definitions);
        continue;
      }
      if (usesMatchedTarget(action)) continue;
      if (action.type === 'player.attach') checkSeat(action, entities, availableTracks, definitions);
      else if (isPlayerAction(action.type)) validatePlayerAction(action, paths);
      else if (isStateAction(action.type)) {
        if (action.owner?.ref !== 'hitOwner') checkOwner(action.owner, entities);
        validateStateAction(action, context);
      } else if (isTimerAction(action.type)) {
        if (targetsSavedTimer(action) && !definitions.timer.has(action.target)) {
          throw new OperationError('OBJECT_NOT_FOUND', 'Unknown saved timer.');
        }
      }
      else if (action.type.startsWith('motion.')) {
        if (!definitions.motion.has(action.target)) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown action motion.');
      }
      else if (action.type === 'animation.crossfade' || action.type === 'animation.setLayer') {
        animationLayerSelection(action, availableTracks);
      } else if (action.type.startsWith('animation.')) {
        const track = availableTracks.get(action.target);
        if (!track) throw new OperationError('ANIMATION_NOT_FOUND', 'Unknown action animation.');
        if (action.type === 'animation.seek' &&
            (action.time?.ref === 'random' ? (action.time.range?.[1] ?? 1) : action.time) > (track.duration ?? Infinity)) {
          throw new OperationError('INVALID_PARAMETERS', 'Seek time exceeds the track duration.');
        }
      } else if (action.type.startsWith('particles.')) {
        const config = emitter(action.target, entities);
        if (action.type === 'particles.burst') checkBurst(config, action.count);
      }
      else if (action.type.startsWith('volume.')) {
        if (!definitions.volume.has(action.target)) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown action volume.');
      }
      else if (action.type === 'trigger.setEnabled') {
        if (action.target !== id && !definitions.trigger.has(action.target)) {
          throw new OperationError('OBJECT_NOT_FOUND', 'Unknown trigger ID.');
        }
      } else lookup(action.target, entities);
    }
  }

  function checkRotation(q) {
    if (q && Math.abs(Math.hypot(...q) - 1) > 1e-5) throw new OperationError('INVALID_PARAMETERS', 'Use a unit quaternion.');
  }

  function validateBody(id, d, available, definitions, entities) {
    const reject = message => { throw new OperationError('INVALID_PARAMETERS', message); };
    const entity = lookup(d.target, entities);
    if (['light', 'emitter', 'instances'].includes(entity.type)) reject('Attach physics to a mesh or group.');
    for (const row of definitions.physics.values()) {
      if (row.id !== id && row.definition.target === d.target) reject('Only one body per entity.');
    }
    if (d.body !== 'dynamic' && ['mass','gravityScale','velocity','angularVelocity','linearDamping','angularDamping','ccd','sleeping','canSleep'].some(k => k in d)) {
      reject('Only dynamic bodies accept mass, velocities, gravity, damping, CCD and sleep settings.');
    }
    if (d.sleeping && d.canSleep === false) reject('Enable sleeping before starting asleep.');
    if (d.body !== 'kinematic') {
      for (let node = entity; node; node = node.parent && lookup(node.parent.id, entities)) {
        if ((node.parent && node.parent.kind !== 'group') ||
            [...available.values()].some(t => t.targetId === node.id && t.property !== 'color') ||
            [...definitions.navigation.values()].some(r => r.definition.groupId === node.id) ||
            ['pressable','motion'].some(k => [...definitions[k].values()].some(r => r.definition.target === node.id)) ||
            node !== entity && [...definitions.physics.values()].some(r => r.definition.target === node.id && r.definition.body !== 'fixed')) {
          reject('Remove the transform driver on ' + node.id + ' or use a kinematic body.');
        }
      }
    }
    for (const c of d.colliders) {
      checkRotation(c.rotation);
      if (c.shape === 'trimesh' && d.body === 'dynamic') reject('Use convex geometry for dynamic bodies.');
      if (!c.vertices) continue;
      const points = c.vertices.map(p => new Vector3(...p));
      if (c.triangles) {
        for (const face of c.triangles) {
          const [a,b,e] = face.map(i => points[i]);
          if (!a || !b || !e || !b.clone().sub(a).cross(e.clone().sub(a)).lengthSq()) reject('Invalid triangle indices or area.');
        }
      } else {
        const offsets = points.map(p => p.clone().sub(points[0]));
        const axis = offsets.find(v => v.lengthSq());
        const normal = axis && offsets.map(v => v.clone().cross(axis)).find(n => n.lengthSq());
        if (!normal || !offsets.some(v => Math.abs(v.dot(normal)) > 1e-10)) reject('Convex vertices must enclose volume.');
      }
    }
  }

  function validateBehavior(kind, id, definition, availableTracks = tracks, definitions = behaviors, entities = objects) {
    if (kind === 'gravitySettings' && id !== 'gravity') throw new OperationError('INVALID_PARAMETERS', 'Invalid gravity settings ID.');
    if (kind === 'physics') validateBody(id, definition, availableTracks, definitions, entities);
    if (kind === 'trigger' && definition.source.type === 'physics' && !definitions.physics.has(definition.source.physics)) {
      throw new OperationError('OBJECT_NOT_FOUND', 'Unknown physics source.');
    }
    if (kind === 'volume') {
      if (definition.anchor.ref === 'entity') lookup(definition.anchor.id, entities);
      checkOwner(definition.owner, entities);
    }
    if (kind === 'motion') {
      lookup(definition.target, entities);
      for (const row of definitions.motion.values()) {
        if (row.id !== id && row.definition.target === definition.target) {
          throw new OperationError('INVALID_PARAMETERS', 'Only one motion can drive each entity.');
        }
      }
    }
    if (kind === 'pressable') {
      lookup(definition.target, entities);
      for (const row of definitions.pressable.values()) {
        if (row.id !== id && row.definition.target === definition.target) {
          throw new OperationError('INVALID_PARAMETERS', 'The target already has a pressable.');
        }
      }
      const largest = Math.max(...definition.axis.map(Math.abs));
      if (!largest || definition.threshold > definition.travel) {
        throw new OperationError('INVALID_PARAMETERS', 'The axis must be nonzero and threshold must not exceed travel.');
      }
      const axis = definition.axis.map(value => value / largest);
      const length = Math.hypot(...axis);
      definition = { ...definition, axis: axis.map(value => value / length) };
    }
    if (kind === 'control') {
      const { min, max, initial, inputs, tracks: ids, playerPosition } = definition;
      if (min >= max || initial < min || initial > max ||
          new Set(ids).size !== ids.length || !uniqueControlInputs(inputs)) {
        throw new OperationError('INVALID_PARAMETERS', 'Use ordered bounds, an in-range initial value and unique inputs and tracks.');
      }
      if (!ids.length && !playerPosition) {
        throw new OperationError('INVALID_PARAMETERS', 'Bind at least one animation track or the player position.');
      }
      for (const input of inputs) {
        if (!input.thumbstick && !definitions.pressable.has(input.pressable)) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown control pressable.');
      }
      for (const key of ids) {
        const track = availableTracks.get(key);
        if (!track) throw new OperationError('ANIMATION_NOT_FOUND', 'Unknown control track.');
        if (track.syncId || track.loop !== 'once' || track.duration == null) {
          throw new OperationError('INVALID_PARAMETERS', 'Controls require independent once tracks with a finite duration.');
        }
      }
      for (const row of definitions.control.values()) {
        if (row.id === id) continue;
        if (playerPosition && row.definition.playerPosition) {
          throw new OperationError('INVALID_PARAMETERS', 'The player position can belong to only one control.');
        }
        if (row.definition.tracks.some(key => ids.includes(key))) {
          throw new OperationError('INVALID_PARAMETERS', 'A track can belong to only one control.');
        }
      }
    }
    if (kind === 'trigger') {
      const { source, actions } = definition;
      if (source.type === 'lineOfSight') {
        for (const point of [source.from, source.to]) validatePoint(point, entities);
        for (const key of source.exclude ?? []) if (!definitions.volume.has(key)) {
          throw new OperationError('OBJECT_NOT_FOUND', 'Unknown excluded volume.');
        }
      }
      validatePlane(source.intersection);
      if (source.cast && source.intersection) throw new OperationError('INVALID_PARAMETERS', 'Choose one controller filter.');
      if (source.cast) {
        const { from, to, volume, set, match } = source.cast;
        for (const point of [from, to]) validatePoint(point, entities);
        if (volume) {
          const member = definitions.volume.get(volume);
          if (!member) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown cast filter volume.');
          if (!member.definition.querySets?.includes(set)) {
            throw new OperationError('INVALID_PARAMETERS', 'The cast filter volume must belong to its query set.');
          }
        } else if (!Object.keys(match.ownerState ?? {}).length && !Object.keys(match.properties ?? {}).length) {
          throw new OperationError('INVALID_PARAMETERS', 'Supply at least one typed cast match criterion.');
        }
      }
      validateStateThreshold(source, definitions.state);
      validateFlow(actions, definition.condition, triggerAction, (key, owner) => initialStateValue(definitions.state, key, owner), source);
      const issue = matchedTargetIssue({ source, actions: leaves(actions) });
      if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
      if (source.type === 'spatial' || source.type === 'collision') {
        if (source.type === 'collision' && !definitions.motion.has(source.motion)) {
          throw new OperationError('OBJECT_NOT_FOUND', 'Unknown source motion.');
        }
        if (source.type === 'spatial' && !definitions.volume.has(source.volume)) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown detection volume.');
        for (const { anchor } of source.targets) {
          if (anchor.ref === 'entity') lookup(anchor.id, entities);
        }
      }
      if (source.type === 'navigation' && !definitions.navigation.has(source.navigation)) {
        throw new OperationError('OBJECT_NOT_FOUND', 'Unknown navigation binding.');
      }
      if (source.type === 'pressable' && !definitions.pressable.has(source.pressable)) {
        throw new OperationError('OBJECT_NOT_FOUND', 'Unknown pressable.');
      }
      if (source.type === 'timer' && source.scope !== 'temporary' && !definitions.timer.has(source.timer)) {
        throw new OperationError('OBJECT_NOT_FOUND', 'Unknown saved timer.');
      }
      if (source.type === 'animation' && !availableTracks.has(source.animation)) {
        throw new OperationError('ANIMATION_NOT_FOUND', 'Unknown source animation.');
      }
      validateActions(actions, id, availableTracks, definitions, entities, source.cast?.match);
    }
    return definition;
  }

  for (const [kind, { operations: definitions }] of Object.entries(behaviorCollections)) {
    operations.push(...Object.values(definitions));
    function find(id) {
      const row = behaviors[kind].get(id);
      if (!row) throw new OperationError('OBJECT_NOT_FOUND', `Unknown ${kind} ID.`);
      return row;
    }
    async function write(id, definition, signal) {
      if (kind === 'navigation') {
        if (definition) {
          findMap(definition.mapId);
          definition = { faceRoute: false, autoStart: false, pivotOffset: [0, 0, 0], ...definition };
        } else protectReferences(behaviors, new Set([id]), 'navigation');
      }
      if (definition && kind === 'trigger') {
        validateFlow(definition.actions, definition.condition, triggerAction, (key, owner) => initialStateValue(behaviors.state, key, owner), definition.source);
        definition = { ...definition, actions: definition.actions.map(resolveSeat) };
      }
      if (definition) definition = validateBehavior(kind, id, definition);
      if (kind === 'volume' && definition) {
        for (const { definition: trigger } of behaviors.trigger.values()) {
          const cast = trigger.source.cast;
          if (cast?.volume === id && !definition.querySets?.includes(cast.set)) {
            throw new OperationError('INVALID_PARAMETERS', 'A controller cast filter still uses this volume in its query set.');
          }
        }
      }
      const row = { id, definition, ...(kind === 'navigation' && { revision: randomUUID() }) };
      const next = new Map(behaviors[kind]);
      if (definition) next.set(id, row);
      else next.delete(id);
      const editedBehaviors = { ...behaviors, [kind]: next };
      const nextBehaviors = definition ? editedBehaviors : removeOrphanedBehaviors(editedBehaviors, objects, tracks);
      await commit(objects, nextId, null, signal, { behaviors: nextBehaviors, edited: { [kind]: id } });
      return definition ? row : { id };
    }
    if (kind === 'gravitySettings') {
      registry.registerDefinition(definitions.get, () => behaviors.gravitySettings.values().next().value?.definition ?? { gravity: [0, -9.81, 0] });
      mutate(definitions.set, async (definition, signal) => {
        await write('gravity', definition, signal);
        return definition;
      });
      continue;
    }
    mutate(definitions.create, (definition, signal) => {
      if (behaviors[kind].size >= behaviorCollections[kind].list.maxItems) throw new OperationError('OBJECT_LIMIT', `Too many ${kind} definitions.`);
      return write(`${kind}-${randomUUID()}`, definition, signal);
    });
    mutate(definitions.replace, ({ id, definition }, signal) => {
      find(id);
      return write(id, definition, signal);
    });
    mutate(definitions.delete, ({ id }, signal) => {
      find(id);
      return write(id, null, signal);
    });
    registry.registerDefinition(definitions.get, ({ id }) => find(id));
    registry.registerDefinition(definitions.list, () => [...behaviors[kind].values()]);
  }
  for (const definition of Object.values(behaviorLiveOperations)) {
    operations.push(definition);
    registry.registerDefinition(definition, async (params, signal) => {
      if (!queryViewer && definition.name.startsWith('spawn.')) throw new OperationError('DISCONNECTED', 'Connect a viewer to inspect live copies.');
      if (!queryViewer && definition === behaviorLiveOperations.inspectNavigation) {
        throw new OperationError('DISCONNECTED', 'Connect a viewer to inspect group navigation.');
      }
      if (definition === behaviorLiveOperations.cast || definition === behaviorLiveOperations.spatialQuery) {
        for (const point of [params.from, params.to, params.position]) validatePoint(point, objects);
      }
      if (params.owner) checkOwner(params.owner);
      if (definition === behaviorLiveOperations.execute) {
        const { actions } = params;
        validateFlow(actions, undefined, actionSchema, (key, owner) => initialStateValue(behaviors.state, key, owner));
        const resolved = actions.map(resolveSeat);
        for (const action of leaves(resolved)) {
          if (action.type === 'assembly.spawn') checkSpawn(action);
          if (isStateAction(action.type)) {
            checkOwner(action.owner);
            for (const ref of stateActionRefs(action)) checkOwner(ref.owner);
          }
          validatePosition(action, objects, tracks, behaviors);
          if (action.type === 'entity.setPosition' && navigationMaps.some(row =>
            row.summary.fresh && row.inputs.entities.includes(action.target))) {
            throw new OperationError('NAVIGATION_CONFLICT', 'Cannot move baked geometry. Author a trigger and rebake.');
          }
          if (action.type.startsWith('navigation.')) {
            const binding = validateNavigationAction(action, behaviors);
            if (action.type === 'navigation.goTo') freshMap(binding.mapId);
          }
          if (action.type !== 'entity.setVisible') continue;
          const map = navigationMaps.find(row => row.summary.fresh && row.inputs.support.includes(action.target));
          if (map) throw new OperationError('NAVIGATION_CONFLICT',
            'Cannot change visibility of baked support for ' + map.summary.mapId + '. Edit the authored scene instead.');
        }
        for (const action of resolved) {
          if (action.type === 'flow.if') validateActions([action], undefined, tracks, behaviors, objects);
          else {
            if (action.type === 'animation.crossfade' || action.type === 'animation.setLayer') animationLayerSelection(action, tracks);
            validateRandomAction(action);
            if (action.type === 'player.attach') checkSeat(action, objects, tracks, behaviors);
            validatePlayerAction(action, paths);
          }
        }
        params = { actions: resolved };
      }
      const reply = await queryViewer(definition.name, params, signal);
      if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
      if (invalid(reply.result, definition.response, 'result')) {
        throw new OperationError('INVALID_RESPONSE', 'The viewer returned invalid runtime state.');
      }
      return reply.result;
    });
  }

  registry.registerDefinition(inspectTransformOperation, async ({ id: value }, signal) => {
    const { id } = reference(value);
    const reply = await queryViewer(inspectTransformOperation.name, { id }, signal);
    if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
    if (invalid(reply.result, inspectTransformOperation.response, 'result') || reply.result.id !== id) {
      throw new OperationError('INVALID_RESPONSE', 'The viewer returned an invalid transform sample.');
    }
    return reply.result;
  });

  registerAnimationOperations({
    registry, mutate, lookup: reference, resolve,
    async parentFrame(object, signal) {
      if (!object.parent) return null;
      const matrix = frameFor(object.parent, await evaluation([object.parent], signal));
      return { inverse: invertFrame(matrix), rotation: orthogonalTransform(matrix).rotation };
    },
    getTracks: () => tracks,
    getAssets: () => clipAssets,
    commitAssets: (next, signal) => commit(objects, nextId, null, signal, { clipAssets: next }),
    getPaths: () => paths,
    commitPaths(next, signal) {
      for (const { definition } of behaviors.trigger.values()) {
        if (leaves(definition.actions).some(action => action.pathId && !next.has(action.pathId))) {
          throw new OperationError('INVALID_PARAMETERS', 'The path is still used by a player ride trigger.');
        }
      }
      const added = [...next.values()].find(asset => !paths.has(asset.id));
      const deleted = [...paths.keys()].find(id => !next.has(id));
      return commit(objects, nextId, { type: 'scene.path', added, deleted }, signal, { paths: next });
    },
    commit: (next, signal, upsert, deleted = []) => {
      for (const { definition } of behaviors.control.values()) {
        if (definition.tracks.some(id => next.has(id) && (next.get(id).loop !== 'once' || next.get(id).duration == null))) {
          throw new OperationError('INVALID_PARAMETERS', 'Detach the control before changing the loop or removing the duration.');
        }
      }
      if (upsert.length) {
        for (const { id, definition } of behaviors.trigger.values()) {
          if (leaves(definition.actions).some(action => action.type === 'animation.seek' && upsert.some(t => t.id === action.target))) {
            validateBehavior('trigger', id, definition, next);
          }
        }
      }
      const { animations, paths } = animationPayload(upsert);
      return commit(objects, nextId, { type: 'scene.animations', upsert: animations, paths, deleted },
        signal, { tracks: next });
    },
    publishPlayback(next, upsert) {
      tracks = next;
      publish({ type: 'scene.playback', tracks: upsert.map(({ id, playback }) => ({ id, playback })) });
    },
    async transform(object, signal) {
      let hasPressable = false;
      if (behaviors.pressable.size) {
        const targets = new Set([...behaviors.pressable.values()].map(row => row.definition.target));
        for (let entry = object; entry; entry = objects.get(groupParentId(entry))) {
          if (targets.has(entry.id)) {
            hasPressable = true;
            break;
          }
        }
      }
      const context = await evaluation([object.parent], signal, true, hasPressable);
      const { id, pivot = [0, 0, 0], position, rotation, scale } = object;
      const authored = { position, rotation, scale };
      const reference = referenceParent(object.parent);
      const pose = reference && context.snapshot?.[reference];
      const tracking = reference ? { reference, status: pose?.status ?? 'unavailable', sampledAt: pose?.sampledAt ?? null } : undefined;
      if (tracking?.status === 'unavailable') return { id, pivot, authored, evaluated: null, world: null, tracking };
      const parentWorld = frameFor(object.parent, context);
      evaluator.evaluate(object, tracksFor(object.id), context.now, parentWorld);
      const offset = context.snapshot?.pressableOffsets?.get(id);
      const evaluated = {
        position: offset ? evaluator.position.toArray().map((value, index) => value + offset[index])
          : evaluator.position.toArray(),
        rotation: evaluator.rotation.toArray(),
        scale: object.type === 'group' ? evaluator.scale.x : evaluator.scale.toArray(),
      };
      const describeWorld = animated => {
        const matrix = world(object, context, animated);
        return { matrix: matrix.toArray(), position: new Vector3().fromArray(pivot).applyMatrix4(matrix).toArray() };
      };
      return { id, pivot, authored, evaluated, ...(tracking ? { tracking } : {}),
        world: { authored: describeWorld(false), evaluated: describeWorld(true) },
      };
    },
  });

  function checkParticles(data) {
    const issue = particleIssue(data.particles);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
    let capacity = data.particles.capacity;
    for (const other of objects.values()) if (other.id !== data.id) capacity += other.particles?.capacity ?? 0;
    if (capacity > maxSceneParticleCapacity) {
      throw new OperationError('OBJECT_LIMIT', 'The total scene particle capacity limit has been reached.');
    }
  }

  function emitter(id, entities = objects) {
    const object = lookup(id, entities);
    if (object.type !== 'particleEmitter') throw new OperationError('INVALID_PARAMETERS', 'The object must be a particle emitter.');
    return object.particles;
  }

  function checkBurst(config, count) {
    const issue = burstIssue(config, count);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
  }

  for (const [action, definition] of Object.entries(particleControls)) {
    mutate(definition, ({ id }) => {
      emitter(id);
      const previous = particlePlayback.get(id);
      const paused = action === 'reset' ? previous?.paused ?? false : action === 'pause';
      const revision = action === 'reset' ? (previous?.revision ?? 0) + 1 : previous?.revision ?? 0;
      const playback = { id, paused, revision };
      particlePlayback.set(id, playback);
      publish({ type: 'scene.particlePlayback', playback });
      return { id, paused };
    });
  }

  mutate(particleStatsOperation, async ({ id }, signal) => {
    emitter(id);
    const reply = await queryViewer(particleStatsOperation.name, { id }, signal);
    if (!reply.success) throw new OperationError(reply.error.code, reply.error.message);
    if (invalid(reply.result, particleStatsOperation.response) || reply.result.id !== id) {
      throw new OperationError('INVALID_RESPONSE', 'The viewer returned invalid particle statistics.');
    }
    return reply.result;
  });

  async function fitScatter(recipe, count, object, signal) {
    if (!recipe.terrain) return generateScatter(recipe, count);
    const { terrainId, origin } = recipe.terrain;
    const asset = terrainId === terrainAsset?.id ? terrainAsset : await terrainMetadata(terrainId);
    if (!asset) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown scatter terrain asset.');
    const context = await evaluation([object.parent], signal);
    const frame = world(object, context).toArray();
    const field = terrainSamplerKey(recipe.terrain) === terrainSamplerKey(terrain)
      ? await getTerrainSampler(asset, origin)
      : createHeightfield(asset.manifest, origin, await readTerrainGrid(asset));
    signal?.throwIfAborted();
    return generateScatter(recipe, count, field, frame);
  }

  async function create({ type, geometry, meshId, instances, recipe, particles, light, ...changes }, signal) {
    const size = { ...geometryDefaults[type], ...geometry };
    const issue = geometryIssue(type, size);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
    if (objects.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
    if (light && [...objects.values()].filter(object => object.type === 'light').length >= maxLights) {
      throw new OperationError('OBJECT_LIMIT', `A scene supports up to ${maxLights} lights.`);
    }
    const counter = nextId + 1;
    const data = prepare(changes, {
      id: `object-${counter}`, type, ...(individual(type) ? surfaceDefaults : {}),
      ...(type === 'light' ? { light: normalizeLight(light) } :
        type === 'particleEmitter' ? { particles: { ...particleDefaults, ...particles } } :
        { ...(meshId ? { meshId } : { geometry: size }), material: { ...defaults } }),
      position: type === 'instanced' || type === 'light' ? [0, 0, 0] : [0, 1.5, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
      visible: true,
    });
    if (data.particles) checkParticles(data);
    if (data.material) await validateAssets(bindMaterial(data, changes, materials));
    await prepareCreation(data, changes, signal);
    let nextCollections = collections;
    let binary;
    if (type === 'instanced') {
      const count = recipe ? scatterCount(recipe) : instances.length;
      checkCapacity(count);
      const collection = recipe ? await fitScatter(recipe, count, data, signal)
        : { nextId: count, rows: new Map(instances.map((instance, index) => [index + 1, prepareInstance(instance)])) };
      if (recipe) data.generator = scatterGenerator;
      data.instanceCount = count;
      nextCollections = new Map(collections).set(data.id, collection);
      if (count && !validationTracks) binary = packInstances(collection.rows);
    }
    checkedEntity(data);
    await commit(new Map(objects).set(data.id, data), counter, { type: 'scene.upsert', object: data },
      signal, { collections: nextCollections, binary });
    return data;
  }
  mutate(definitions.create, create);
  mutate(definitions.createInstances, ({ instances, recipe, ...params }, signal) => {
    if (instances && recipe) throw new OperationError('INVALID_PARAMETERS', 'Choose instances or recipe.');
    return create({ ...params, type: 'instanced', instances: instances ?? [], recipe }, signal);
  });

  mutate(definitions.replacePopulation, async ({ id, recipe, instances }, signal) => {
    lookupCollection(id);
    const previous = lookup(id);
    const instanceCount = recipe ? scatterCount(recipe) : instances.length;
    checkCapacity(Math.max(0, instanceCount - previous.instanceCount));
    const object = { ...previous, instanceCount };
    if (recipe) object.generator = scatterGenerator;
    else delete object.generator;
    const collection = recipe ? await fitScatter(recipe, instanceCount, object, signal)
      : { nextId: instanceCount, rows: new Map(instances.map((row, i) => [i + 1, prepareInstance(row)])) };
    await commit(new Map(objects).set(id, object), nextId, { type: 'scene.upsert', object, resetInstances: true }, signal,
      { collections: new Map(collections).set(id, collection), binary: instanceCount && !validationTracks ? packInstances(collection.rows) : undefined });
    return object;
  });

  function checkCapacity(added, lastId = 0) {
    let total = 0;
    for (const { instanceCount } of objects.values()) total += instanceCount ?? 0;
    if (added && (total + added > (limits.maxInstances ?? 100000) || lastId + added > 0xffffffff)) {
      throw new OperationError('INSTANCE_LIMIT', 'The scene instance limit or collection ID limit has been reached.');
    }
  }

  async function saveInstances(id, collection, change, signal, binary) {
    const object = { ...lookup(id), instanceCount: collection.rows.size };
    await commit(new Map(objects).set(id, object), nextId, { type: 'scene.instances', id, ...change },
      signal, { collections: new Map(collections).set(id, collection), binary });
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
    const { rows, unavailable, recipe } = lookupCollection(id);
    const collection = lookup(id);
    if (!instanceIds && limit === undefined) return recipe ? { collection, recipe } : { collection };
    if (unavailable) throw new OperationError('OBJECT_NOT_FOUND', 'Scatter placement is unavailable. Restore its terrain asset or replace the scatter recipe.');
    const entries = instanceIds ? selectInstances(rows, instanceIds) : rows;
    const instances = [];
    for (const [instanceId, transform] of entries) {
      if (offset-- > 0) continue;
      instances.push({ id: instanceId, ...transform });
      if (instances.length === limit) break;
    }
    return { collection, instances };
  });

  async function update({ id: value, geometry, particles, light, positionSpace = 'world', ...changes }, signal) {
    const previous = reference(value);
    const { id } = previous;
    if (!individual(previous.type) && ('walkable' in changes || 'collidable' in changes)) {
      throw new OperationError('INVALID_PARAMETERS', 'Only individual primitives and uploaded meshes support walkable and collidable.');
    }
    if (previous.type === 'group' && (geometry || changes.meshId || changes.material || changes.name !== undefined) ||
        previous.type !== 'group' && changes.label !== undefined) {
      throw new OperationError('INVALID_PARAMETERS', 'Groups use labels and transforms. Geometry and materials require a mesh entity.');
    }
    if (changes.scale !== undefined && (typeof changes.scale === 'number') !== (previous.type === 'group')) {
      throw new OperationError('INVALID_PARAMETERS', previous.type === 'group'
        ? 'Group scale must be a single positive number.' : 'Object and collection scale must contain three positive factors.');
    }
    if (positionSpace === 'local' && changes.position && !Array.isArray(changes.position)) {
      throw new OperationError('INVALID_PARAMETERS', 'Device and mark positions are always world-space.');
    }
    if (changes.meshId && !previous.meshId) {
      throw new OperationError('INVALID_PARAMETERS', 'Geometry replacement requires a mesh object.');
    }
    if ((particles && !previous.particles) || (!previous.material && (geometry || changes.material || changes.materialId !== undefined))) {
      throw new OperationError('INVALID_PARAMETERS', 'Particle configuration requires an emitter. Geometry and materials require a mesh.');
    }
    const data = prepare(changes, previous);
    if (light) {
      if (!previous.light) throw new OperationError('INVALID_PARAMETERS', 'A light patch requires a light.');
      const issue = invalid(light, lightPatch(previous.light.kind), 'params.light');
      if (issue || !Object.keys(light).length) {
        throw new OperationError('INVALID_PARAMETERS', issue ?? 'Supply a nonempty light patch.');
      }
      data.light = normalizeLight({ ...previous.light, ...light });
    }
    if (particles) {
      data.particles = { ...previous.particles, ...particles };
      checkParticles(data);
      if ('capacity' in particles || 'simulationSpace' in particles) {
        for (const { definition } of behaviors.trigger.values()) {
          for (const action of leaves(definition.actions)) {
            if (action.type === 'particles.burst' && action.target === data.id) checkBurst(data.particles, action.count);
          }
        }
      }
    }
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
    if (data.material) await validateAssets(bindMaterial(data, changes, materials), previous);
    if (changes.position && positionSpace === 'world') {
      const context = await placementContext(changes.position, data.parent, signal);
      if (!Array.isArray(changes.position)) data.position = await resolve(changes.position, signal, context);
      if (data.parent) {
        const parentWorld = frameFor(data.parent, context);
        data.position = new Vector3().fromArray(data.position).applyMatrix4(invertFrame(parentWorld)).toArray();
      }
    }
    if (changes.pivot && changes.position === undefined) {
      const tracks = tracksFor(id);
      const context = tracks.some(track => track.path) ? await evaluation([data.parent], signal) : { now: performance.now() };
      const parentWorld = tracks.some(track => track.path) ? frameFor(data.parent, context) : undefined;
      evaluator.evaluate(data, tracks, context.now, parentWorld);
      data.position = new Vector3().fromArray(changes.pivot)
        .sub(new Vector3().fromArray(previous.pivot ?? [0, 0, 0]))
        .multiply(evaluator.scale).applyQuaternion(evaluator.rotation)
        .add(new Vector3().fromArray(data.position)).toArray();
      if (!data.position.every(Number.isFinite)) {
        throw new OperationError('INVALID_PARAMETERS', 'The resulting position must be finite.');
      }
    }
    checkedEntity(data);
    const next = new Map(objects).set(id, data);
    if (data.type === 'group') checkHierarchy(next);
    const behaviorProperties = { position: 'position' in changes || 'pivot' in changes, visible: 'visible' in changes, emission: 'enabled' in (particles ?? {}) };
    await commit(next, nextId, { type: 'scene.upsert', object: data,
      ...(Object.values(behaviorProperties).some(Boolean) ? { behaviorProperties } : {}) }, signal);
    return data;
  }
  mutate(definitions.update, update);
  registry.registerDefinition(definitions.get, ({ id }) => reference(id));
  registry.registerDefinition(definitions.list, params => queryScene(current(), params, revision, reference,
    object => world(object, { now: 0 }, false)));
  registry.registerDefinition(definitions.dependencies, ({ kind = 'entity', id, owner }) => {
    if (owner && kind !== 'state') throw new OperationError('INVALID_PARAMETERS', 'Only state dependencies accept owner.');
    return relationships(current()).inspect(kind, kind === 'entity' ? reference(id).id : id, owner);
  });
  function summaryRefs(refs, prefix) {
    const keys = [...new Set(refs.map(ref => ref.key))];
    return { [prefix + 'Keys']: keys, ...(refs.some(ref => ref.owner) ? { [prefix + 'Refs']: refs } : {}) };
  }
  registry.registerDefinition(definitions.summary, () => {
    const childCounts = new Map();
    for (const object of objects.values()) {
      const parentId = groupParentId(object);
      if (parentId) childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
    }
    const entities = [];
    for (const { id, type, name, label, parent, instanceCount, generator, light } of objects.values()) {
      if (parent?.kind === 'group' && type !== 'group' && type !== 'instanced' && !light) continue;
      entities.push({
        id, type, ...(name !== undefined ? { name } : {}), ...(parent ? { parent } : {}),
        ...(type === 'group' ? { label, childCount: childCounts.get(id) ?? 0 } : {}),
        ...(light ? { lightKind: light.kind } : {}),
        ...(type === 'instanced' ? { instanceCount, ...(generator ? { generator } : {}) } : {}),
      });
    }
    const links = (kind, fields) => [...behaviors[kind].values()].map(({ id, definition }) => ({
      id, ...(definition.name !== undefined ? { name: definition.name } : {}), ...fields(definition),
    }));
    return {
      source: 'savedScene', ...(navigationMaps.length ? { navigationMaps: summaries() } : {}), objectCount: objects.size, entities,
      ...(behaviors.navigation.size && { navigation: links('navigation', ({ groupId, mapId, destination }) =>
        ({ groupId, mapId, destination })) }),
      ...(behaviors.physics.size && { physics: links('physics', ({ target }) => ({ target })) }),
      motions: links('motion', ({ target }) => ({ target })),
      volumes: links('volume', ({ anchor, owner, enabled, properties, querySets }) => ({ anchor, ...ownerFields(owner),
        ...(enabled !== undefined && { enabled }), ...(properties && { propertyKeys: Object.keys(properties) }), ...(querySets?.length ? { querySets } : {}) })),
      pressables: links('pressable', ({ target }) => ({ target })),
      triggers: links('trigger', ({ source: { targets, ...source }, actions, condition }) => ({
        ...(condition && summaryRefs(conditionRefs(condition), 'condition')),
        source: { ...source, ...(targets ? { targetCount: targets.length } : {}) },
        actions: actions.map(action => {
          const { type, target, scope } = action;
          if (type === 'flow.if') {
            const nodes = actionNodes([action]);
            const resetOwners = nodes.filter(a => a.type === 'state.resetAll' && a.owner).map(a => a.owner);
            return { type, conditionalCount: nodes.filter(a => a.type === 'flow.if').length,
              ...summaryRefs(nodes.flatMap(a => a.condition ? conditionRefs(a.condition) : isStateAction(a.type) ? stateActionRefs(a) : []), 'state'),
              ...(resetOwners.length && { resetOwners }) };
          }
          const point = action.destination ?? action.position;
          return { type, ...(point?.ref === 'entity' ? { positionTarget: point.id } : {}),
            ...(type === 'particles.burst' && action.direction && { direction: action.direction }),
            ...(action.soundId ? { soundId: action.soundId } : {}),
            ...(action.anchor ? { anchor: action.anchor } : {}), ...(action.channel ? { channel: action.channel } : {}),
            ...(action.pathId ? { pathId: action.pathId } : {}), ...(target ? { target } : {}), ...(scope ? { scope } : {}),
            ...(isStateAction(type) ? { ...ownerFields(action.owner), ...summaryRefs(stateActionRefs(action), 'state') } : {}) };
        }),
      })),
      state: [...behaviors.state.values()].map(({ id, definition, owner }) => ({ key: id, ...ownerFields(owner), type: typeof definition.initial })),
      timers: links('timer', ({ autoStart = false, interval }) => ({ autoStart, repeating: interval !== undefined })),
      controls: links('control', ({ inputs, tracks, playerPosition }) => ({
        pressables: inputs.filter(i => i.pressable).map(i => i.pressable),
        ...(inputs.some(i => i.thumbstick) ? { thumbsticks: inputs.filter(i => i.thumbstick).map(i => i.thumbstick) } : {}),
        tracks, ...(playerPosition ? { drivesPlayer: true } : {}),
      })),
      animations: [...tracks.values()].map(({ id, targetId, property, pathId, syncId }) => ({
        id, targetId, property, ...(pathId ? { pathId } : {}), ...(syncId ? { syncId } : {}),
      })),
    };
  });
  async function deleteEntity({ id: value, preview, revision: expected, cascade }, signal) {
    const { id, type } = reference(value);
    if (expected !== undefined && expected !== revision) throw new OperationError('INVALID_PARAMETERS', 'Stale deletion preview. Preview again.');
    const deleted = [id, ...descendants(objects, id)];
    if (type === 'group' && !preview && !cascade) {
      throw new OperationError('INVALID_PARAMETERS', 'Use group.ungroup to keep children or cascade:true to delete the subtree.');
    }
    const next = new Map(objects);
    const nextCollections = new Map(collections);
    for (const key of deleted) {
      next.delete(key);
      nextCollections.delete(key);
    }
    const nextTracks = new Map([...tracks].filter(([, track]) => next.has(track.targetId)));
    const retained = removeOrphanedBehaviors(behaviors, next, nextTracks);
    if (preview) {
      const report = deletionReport(deleted, behaviors, retained, tracks, nextTracks);
      const blockedBy = [...navigationReferences(behaviors, new Set(deleted)), ...stateBlockers(behaviors, new Set(deleted))];
      if (blockedBy.length) report.blockedBy = blockedBy;
      return { id, revision, report };
    }
    const change = type === 'group' ? { type: 'scene.hierarchy', objects: [], deleted } : { type: 'scene.delete', id };
    await commit(next, nextId, change, signal, { collections: nextCollections, tracks: nextTracks, behaviors: retained });
    return { id, deleted: true, deletedIds: deleted };
  }
  mutate(definitions.delete, deleteEntity);
  const environment = () => ({ floor, floorVisible, viewDistance, fog, sky, terrain });
  registry.registerDefinition(definitions.environment, environment);
  async function configure(patch, signal) {
    const next = { ...environment(), ...patch };
    if (patch.floor?.textureId && !await textureMetadata(patch.floor.textureId)) {
      throw new OperationError('TEXTURE_NOT_FOUND', 'No uploaded texture has that ID.');
    }
    if (patch.floor?.color) next.floor = { color: patch.floor.color.toLowerCase() };
    if (patch.sky?.textureId) {
      const metadata = await textureMetadata(patch.sky.textureId);
      if (!metadata) throw new OperationError('TEXTURE_NOT_FOUND', 'No uploaded texture has that ID.');
      if (metadata.width !== 2 * metadata.height) {
        throw new OperationError('INVALID_PARAMETERS', 'Sky panoramas must have a 2:1 width-to-height ratio.');
      }
    } else if (patch.sky) {
      next.sky = { horizon: patch.sky.horizon.toLowerCase(), overhead: patch.sky.overhead.toLowerCase() };
    }
    const asset = 'terrain' in patch ? await selectedTerrain(next.terrain) : terrainAsset;
    validateView(next, asset);
    if (patch.fog) next.fog = { ...patch.fog, color: patch.fog.color.toLowerCase() };
    const changes = [
      ...('viewDistance' in patch || 'fog' in patch ? [{ type: 'scene.view', viewDistance: next.viewDistance, fog: next.fog }] : []),
      ...('floor' in patch ? [{ type: 'scene.floor', floor: next.floor }] : []),
      ...('floorVisible' in patch ? [{ type: 'scene.floorVisibility', visible: next.floorVisible }] : []),
      ...('sky' in patch ? [{ type: 'scene.sky', sky: next.sky }] : []),
      ...('terrain' in patch ? [{ type: 'scene.terrain', terrain: next.terrain, terrainAsset: asset }] : []),
    ];
    if (changes.length) await commit(objects, nextId, changes.length === 1 ? changes[0] :
      { type: 'scene.transaction', changes }, signal, { settings: { ...next, terrainAsset: asset } });
    return environment();
  }
  mutate(definitions.environmentUpdate, configure);
  mutate(definitions.environmentReset, ({ sections }, signal) => {
    const defaults = { floor: null, floorVisible: true, viewDistance: null, fog: null, sky: null, terrain: null };
    return configure(sections ? Object.fromEntries(sections.map(key => [key, defaults[key]])) : defaults, signal);
  });
  function terrainSamplerKey(selection) {
    return selection && JSON.stringify([selection.terrainId, selection.origin]);
  }

  function getTerrainSampler(asset, origin) {
    if (!terrainSampler) {
      const entry = {
        key: terrainSamplerKey(terrain),
        ready: readTerrainGrid(asset).then(bytes => createHeightfield(asset.manifest, origin, bytes)),
      };
      terrainSampler = entry;
      // Allow retries after a read failure without evicting a newer selection.
      entry.ready.catch(() => {
        if (terrainSampler === entry) terrainSampler = undefined;
      });
    }
    return terrainSampler.ready;
  }

  registry.registerDefinition(terrainOperations.height, async ({ x, z }, signal) => {
    if (!terrain) return { available: false, reason: 'noTerrain' };
    if (!terrainAsset) throw new OperationError('OBJECT_NOT_FOUND', 'The saved terrain asset is missing.');
    const asset = terrainAsset;
    const { origin } = terrain;
    const { minX, maxX, minZ, maxZ } = terrainBounds(asset.manifest, origin);
    if (x < minX || x > maxX || z < minZ || z > maxZ) return { available: false, reason: 'outside' };
    const field = await getTerrainSampler(asset, origin);
    signal?.throwIfAborted();
    return { available: true, y: field.height(x, z) };
  });

  async function selectedTerrain(selection) {
    const asset = selection && await terrainMetadata(selection.terrainId);
    if (selection) {
      if (!asset) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown terrain asset.');
      const { minX, minZ, maxX, maxZ } = terrainBounds(asset.manifest, selection.origin);
      const [spawnX, spawnZ] = selection.spawn;
      if (spawnX < minX || spawnX > maxX || spawnZ < minZ || spawnZ > maxZ) {
        throw new OperationError('INVALID_PARAMETERS', 'The spawn must be inside the terrain bounds.');
      }
    }
    return asset;
  }
  registry.registerDefinition(definitions.getLocomotion, () => locomotion);
  mutate(definitions.setLocomotion, async ({ locomotion: patch }, signal) => {
    const spawn = patch?.spawn === undefined ? locomotion.spawn : patch.spawn;
    const next = patch === null ? defaultLocomotion : {
      ...(spawn && { spawn }),
      walking: { ...locomotion.walking, ...patch.walking },
      turning: { ...locomotion.turning, ...patch.turning },
    };
    await commit(objects, nextId, { type: 'scene.locomotion', locomotion: next }, signal);
    return next;
  });

  mutate(definitions.clear, async (_, signal) => {
    const removed = objects.size;
    await commit(new Map(), nextId, { type: 'scene.clear' }, signal, { collections: new Map(), tracks: new Map(), paths: new Map() });
    return { removed };
  });

  mutate(definitions.clone, async (params, signal) => {
    const root = reference(params.id);
    const frame = params.offset?.some(value => value !== 0)
      ? frameFor(root.parent, await evaluation([root.parent], signal)) : new Matrix4();
    const plan = planClone(current(), root, params, frame, limits);
    return commitClone(plan, signal);
  });

  async function commitClone(plan, signal) {
    checkHierarchy(plan.objects);
    for (const kind of Object.keys(behaviorCollections)) {
      for (const { id, definition } of plan.behaviors[kind].values()) {
        if (!behaviors[kind].has(id)) validateBehavior(kind, id, definition, plan.tracks, plan.behaviors, plan.objects);
      }
    }
    const changes = [], buffers = [];
    for (const object of plan.copies) {
      checkedEntity(object);
      const change = { type: 'scene.upsert', object };
      if (object.instanceCount && !validationTracks) {
        const bytes = packInstances(plan.collections.get(object.id).rows);
        change.length = bytes.length;
        buffers.push(bytes);
      }
      changes.push(change);
    }
    if (plan.fresh.length) {
      const { animations, paths } = animationPayload(plan.fresh);
      changes.push({ type: 'scene.animations', upsert: animations, paths, deleted: [] });
    }
    await commit(plan.objects, plan.counter, { type: 'scene.transaction', changes }, signal, {
      collections: plan.collections, binary: buffers.length ? Buffer.concat(buffers) : undefined,
      tracks: plan.tracks, behaviors: plan.behaviors,
    });
    return plan.result;
  }

  registry.registerDefinition(getLimits, () => spawnLimits);
  mutate(setLimits, async (params, signal) => {
    await commit(objects, nextId, null, signal, { spawnLimits: params });
    return params;
  });
  registerAssemblies({ operations: assemblies, registry, mutate, getTemplates: () => templates, transaction,
    commit: (next, signal) => commit(objects, nextId, null, signal, { templates: next }),
    async capture(group, options) {
      const template = captureGroup(current(), reference(group), options, limits);
      for (const node of template.nodes) if (node.material) await validateAssets(node);
      return template;
    },
    async instantiate(template, label, transform, signal) {
      for (const node of template.nodes) if (node.material) await validateAssets(node);
      const plan = instantiateCapture(current(), template, label, prepare(transform, {}), limits);
      const { id, ids } = await commitClone(plan, signal);
      return { id, ids, nodes: Object.fromEntries(template.nodes.map(node => [node.id, ids[node.id]])) };
    },
    async validate(template, signal) {
      const { nodes, clips } = assemblyValidation(template);
      const scratch = createSceneState(limits, {
        initial: { objects: [], nextId: 0 }, validationTracks: new Map(), async save() {}, publish() {},
      });
      const aliases = new Map();
      assertValidBatch(await validateBatch(nodes, scratch.execute, signal, aliases));
      for (const clip of clips) {
        let clipId;
        const execute = async (...args) => {
          const reply = await scratch.execute(...args);
          if (reply.success) clipId = reply.result.id;
          return reply;
        };
        assertValidBatch(await validateBatch([clip], execute, signal, aliases));
        await scratch.execute('animation.deleteClip', { id: clipId }, signal);
        signal?.throwIfAborted();
      }
    },
  });

  function assertValidBatch(report) {
    const failed = report.results.find(row => !row.success);
    if (failed) throw new OperationError(failed.error.code,
      `operations[${failed.index}] ${failed.operation}: ${failed.error.message}`);
  }

  function current() {
    return { navigationMaps, objects, nextId, collections, templates, spawnLimits, clipAssets, paths, tracks, behaviors, materials, floor, floorVisible, viewDistance, fog, sky, terrain, terrainAsset, locomotion };
  }

  async function transaction(operations, signal, apply, assets) {
    const collector = collectChanges();
    let saved;
    const draft = createSceneState(limits, {
      initial: { ...current(), clipAssets: [...clipAssets.values()], assemblies: [...templates.values()], materials: [...materials.values()], objects: [...objects.values()], paths: savePaths(paths), behaviors: serializeBehaviors() },
      validationTracks: structuredClone(tracks), sounds, terrainAsset, meshBounds,
      meshMetadata: assets ? id => assets.meshMetadata.get(id) ?? meshMetadata?.(id) : meshMetadata,
      textureMetadata: assets ? id => assets.textureMetadata.get(id) ?? textureMetadata?.(id) : textureMetadata,
      async save(data) { saved = data; },
      publish: apply ? collector.publish : () => {},
      queryViewer(operation, params, signal) {
        if ([poseOperation.name, markOperation.name, parentSnapshotOperation.name].includes(operation)) {
          return queryViewer(operation, params, signal);
        }
        throw new OperationError('UNSUPPORTED_BATCH_OPERATION', 'Authoring drafts can only read viewer tracking.');
      },
    });
    const aliases = new Map();
    const report = await validateBatch(operations, draft.execute, signal, aliases);
    if (!apply) return report;
    assertValidBatch(report);
    if (saved) {
      const next = draft.current();
      checkHierarchy(next.objects);
      const { changes, binary } = collector.finish(current(), next);
      signal?.throwIfAborted();
      const previousMaps = navigationMaps;
      const cleared = changes.some(change => change.type === 'scene.clear');
      saved.navigationMaps = cleared ? [] : validationTracks ? navigationMaps : await refreshMaps(navigationMaps, saved);
      if (assets) await assets.save(() => save(saved, signal));
      else await save(saved, signal);
      if (cleared) changes.find(item => item.type === 'scene.clear').clearEpoch = ++clearEpoch;
      else if (previousMaps !== saved.navigationMaps) changes.push(mapChange());
      ({ objects, nextId, collections, templates, spawnLimits, clipAssets, paths, tracks, behaviors, materials, floor, floorVisible, viewDistance, fog, sky, terrain, terrainAsset, locomotion } = next);
      terrainSampler = undefined;
      for (const id of particlePlayback.keys()) if (!objects.has(id)) particlePlayback.delete(id);
      publish({ type: 'scene.transaction', revision, changes }, binary);
    }
    return { aliases: Object.fromEntries(aliases), revision };
  }

  if (!validationTracks) {
    operations.push(validateBatchOperation, applyBatchOperation, glbImportOperation);
    mutate(glbImportOperation, (params, signal) => importGlb(params, signal, transaction));
    mutate(validateBatchOperation, ({ operations }, signal) => transaction(operations, signal, false));
    mutate(applyBatchOperation, ({ operations }, signal) => transaction(operations, signal, true));
  }

  function authoredGeometry() {
    return { objects, collections, terrain, terrainAsset, revision, floor: floorVisible ? floor : null,
      animations: [...tracks.values()], behaviors: serializeBehaviors() };
  }

  return {
    ...(validationTracks ? { current } : {}),
    operations,
    capacity() {
      const rows = [...objects.values()];
      const count = (used, limit) => ({ used, limit, remaining: Math.max(0, limit - used) });
      return {
        objects: count(objects.size, limits.maxObjects),
        navigationMaps: count(navigationMaps.length, mapLimits.maps),
        navigationLimits: { map: mapLimits, query: queryLimits, frame: frameLimits },
        instances: count(rows.reduce((n, o) => n + (o.instanceCount ?? 0), 0), limits.maxInstances ?? 100000),
        lights: count(rows.filter(o => o.light).length, maxLights),
        particles: count(rows.reduce((n, o) => n + (o.particles?.capacity ?? 0), 0), maxSceneParticleCapacity),
        behaviors: Object.fromEntries(behaviorKinds.map(kind => [kind,
          count(behaviors[kind].size, (behaviorCollections[kind] ?? stateDefinitions).list.maxItems)])),
        maxDimension: limits.maxDimension, maxScale: limits.maxScale,
        maxBatchOperations: validateBatchOperation.parameters.properties.operations.maxItems,
        maxBatchActions: behaviorLiveOperations.execute.parameters.properties.actions.maxItems,
      };
    },
    authoredGeometry,
    async navigationAsset(checksum) {
      const row = navigationMaps.find(item => item.summary.fresh && item.checksum === checksum);
      return row && mapBytes(row);
    },
    *snapshot() {
      const unavailableScatter = [];
      for (const [id, collection] of collections) {
        if (collection.unavailable) unavailableScatter.push({ id, terrainId: collection.recipe.terrain.terrainId });
      }
      yield [packAnimations({ type: 'scene.snapshot', ...spawnLibrary(), ...(navigationMaps.length ? mapSnapshot() : {}), objects: [...objects.values()], floor, floorVisible, viewDistance, fog, sky, terrain, terrainAsset, locomotion,
        ...(sounds.size ? { sounds: [...sounds.keys()] } : {}),
        ...(unavailableScatter.length ? { unavailableScatter } : {}),
        particleSession, clearEpoch, ...(Object.values(behaviors).some(rows => rows.size) ? { behaviors: serializeBehaviors() } : {}), ...(particlePlayback.size ? { particlePlayback: [...particlePlayback.values()] } : {}),
        ...(tracks.size || paths.size ? animationPayload([...tracks.values()],
          new Map([...paths].map(([id, asset]) => [id, asset.path]))) : {}) })];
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
