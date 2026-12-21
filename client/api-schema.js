import { stateOwner, actionOwner } from './scene-state.js';
import { worldPosition, anchor as summaryAnchor, segment, castFilter, intersection, relativePosition } from './position-schema.js';
export { relativePosition, worldPosition } from './position-schema.js';
import { terrainSelection, terrainPlacementSchema } from './terrain-schema.js';
import { particleDefinition, particlePatch } from './particle-schema.js';
import { inheritanceModes, parentReferences } from './parenting.js';
import { object } from './operations.js';
import { lightDefinition, shadowSettings } from './lighting-schema.js';

export const textureIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
export const meshIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const operation = (name, description, parameters, response) => ({ name, description, parameters, response });

export const defaultLocomotion = Object.freeze({
  walking: Object.freeze({ enabled: true, speed: 5 }),
  turning: Object.freeze({ enabled: true, speed: 90 }),
});
const movementFields = maximum => ({ enabled: { type: 'boolean' }, speed: { type: 'number', exclusiveMinimum: 0, maximum } });
const walking = movementFields(20);
const turning = movementFields(360);
export const locomotionSchema = object({
  walking: object(walking, ['enabled', 'speed']), turning: object(turning, ['enabled', 'speed']), spawn: worldPosition,
}, ['walking', 'turning']);
export const stickDirections = ['left', 'right', 'up', 'down'];

export const devices = ['headset', 'leftController', 'rightController'];
const number = { type: 'number' };
const boolean = { type: 'boolean' };
const string = { type: 'string' };
export const thumbstickAxis = object({
  hand: { enum: ['left', 'right'] }, axis: { enum: ['x', 'y'] },
}, ['hand', 'axis']);
const array = items => ({ type: 'array', items });
const nonnegativeInteger = { type: 'integer', minimum: 0 };
const sceneLoadResource = object({
  kind: { enum: ['mesh', 'texture', 'sound', 'terrain', 'scatter', 'shadow', 'object'] },
  assetId: string,
  compatibility: { enum: ['compatible', 'incompatible'] },
  status: { enum: ['loaded', 'fallback', 'unavailable'] },
  reason: string,
}, ['kind', 'status']);
const sceneLoadComponent = object({
  id: string,
  status: { enum: ['loaded', 'fallback', 'unavailable', 'default'] },
  resources: array(sceneLoadResource),
}, ['id', 'status', 'resources']);
export const sceneLoadOperation = operation('diagnostics.sceneLoad',
  'Read the connected viewer’s latest scene load results after queued scene updates. Reports resource fallbacks and failures separately from the saved definition.',
  object(), object({
    source: { enum: ['viewer'] }, available: boolean, reason: string, snapshotMs: { type: 'number', minimum: 0 },
    objects: array(sceneLoadComponent), sounds: array(sceneLoadResource), environment: array(sceneLoadComponent),
  }, ['source', 'available', 'objects', 'environment']));

export const tuple = (length, items = number) => ({ type: 'array', minItems: length, maxItems: length, items });
const sampleFields = { id: string, source: { enum: ['runtime'] }, sampledAt: number };
const sampleKeys = [...Object.keys(sampleFields), 'available'];
export const inspectTransformOperation = operation('scene.inspectTransform',
  'Read the latest viewer-evaluated world matrix and pivot by ID or group label. sampledAt is viewer epoch milliseconds.',
  object({ id: { type: 'string', minLength: 1, maxLength: 120 } }, ['id']),
  { oneOf: [
    object({ ...sampleFields, available: { enum: [true] }, positionOverride: tuple(3), tracking: { enum: ['current', 'lastKnown'] },
      world: object({ position: tuple(3), matrix: tuple(16) }, ['position', 'matrix']) },
    [...sampleKeys, 'tracking', 'world']),
    object({ ...sampleFields, available: { enum: [false] }, reason: string, world: { type: 'null' } },
      [...sampleKeys, 'reason', 'world']),
  ] });

export const animationEasing = { enum: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'step'] };
export const animationTime = { type: 'number', minimum: 0, maximum: 86400 };
export const worldPath = object({
  points: { type: 'array', items: worldPosition, minItems: 2, maxItems: 128 },
  interpolation: { enum: ['linear', 'catmull-rom'] },
  closed: { type: 'boolean' },
}, ['points', 'interpolation', 'closed']);
const motionDistance = { type: 'number', minimum: 0 };
const motionUnits = { enum: ['meters', 'normalized'] };
const motionKeyframes = items => ({ type: 'array', minItems: 2, maxItems: 256, items });
export const pathMotion = { oneOf: [
  object({ mode: { enum: ['constant-speed'] }, speed: { type: 'number', exclusiveMinimum: 0 } }, ['mode', 'speed']),
  object({ mode: { enum: ['spatial-speed'] }, units: motionUnits,
    points: motionKeyframes(object({ distance: motionDistance, speed: motionDistance, dwell: animationTime },
      ['distance', 'speed'])),
  }, ['mode', 'points']),
  object({ mode: { enum: ['distance-time'] }, units: motionUnits,
    keyframes: motionKeyframes(object({ time: animationTime, distance: motionDistance, easing: animationEasing },
      ['time', 'distance'])),
  }, ['mode', 'keyframes']),
] };
const position = tuple(3);
const rotation = tuple(4, { type: 'number', minimum: -1, maximum: 1 });
export const rgb = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
export const floorSchema = { oneOf: [
  { type: 'null' },
  object({ color: rgb }, ['color']),
  object({ textureId: textureIdSchema, tileSize: { type: 'number', minimum: 0.01, maximum: 1000 } },
    ['textureId', 'tileSize']),
] };
export const viewDistanceSchema = { oneOf: [
  { type: 'null' }, { type: 'number', exclusiveMinimum: 0.05, maximum: 2000000 },
] };
export const fogSchema = { oneOf: [
  { type: 'null' },
  object({ color: rgb, startDistance: { type: 'number', minimum: 0 }, endDistance: { type: 'number', exclusiveMinimum: 0 } },
    ['color', 'startDistance', 'endDistance']),
] };

export function automaticDistance(bounds, immersive = false) {
  return bounds ? Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) + 50 : immersive ? 50 : 30;
}

export const skySchema = { oneOf: [
  { type: 'null' },
  object({ horizon: rgb, overhead: rgb }, ['horizon', 'overhead']),
  object({ textureId: textureIdSchema, yaw: { type: 'number', minimum: -360, maximum: 360 } }, ['textureId']),
] };
const unit = { type: 'number', minimum: 0, maximum: 1 };
const material = { color: rgb, roughness: unit, metalness: unit, opacity: unit };
const materialProperties = { ...material, emissive: rgb, emissiveIntensity: { type: 'number', minimum: 0, maximum: 1000 },
  emissiveUsesTexture: boolean,
  doubleSided: boolean, textureId: { oneOf: [textureIdSchema, { type: 'null' }] } };
export const geometryDefaults = {
  box: { width: 0.3, height: 0.3, depth: 0.3 },
  sphere: { radius: 0.15 },
  cylinder: { radiusTop: 0.15, radiusBottom: 0.15, height: 0.3 },
  cone: { radius: 0.15, height: 0.3, radialSegments: 24 },
  plane: { width: 0.3, height: 0.3 },
  circle: { radius: 0.15, segments: 24 },
  ring: { innerRadius: 0.08, outerRadius: 0.15, segments: 24 },
  capsule: { radius: 0.12, height: 0.3, capSegments: 4, radialSegments: 12 },
  torus: { radius: 0.15, tube: 0.04, radialSegments: 8, tubularSegments: 24 },
  torusKnot: { radius: 0.15, tube: 0.025, radialSegments: 6, tubularSegments: 48 },
  tetrahedron: { radius: 0.15, detail: 0 },
  octahedron: { radius: 0.15, detail: 0 },
  dodecahedron: { radius: 0.15, detail: 0 },
  icosahedron: { radius: 0.15, detail: 0 },
  roundedBox: { width: 0.3, height: 0.3, depth: 0.3, radius: 0.04, segments: 1 },
  teapot: { size: 0.15, segments: 4 },
};

const tessellation = {
  cone: { radialSegments: [3, 96] },
  circle: { segments: [3, 96] },
  ring: { segments: [3, 96] },
  capsule: { capSegments: [1, 12], radialSegments: [3, 48] },
  torus: { radialSegments: [3, 24], tubularSegments: [3, 96] },
  torusKnot: { radialSegments: [3, 16], tubularSegments: [12, 128] },
  tetrahedron: { detail: [0, 4] },
  octahedron: { detail: [0, 4] },
  dodecahedron: { detail: [0, 4] },
  icosahedron: { detail: [0, 4] },
  roundedBox: { segments: [1, 6] },
  teapot: { segments: [2, 8] },
};

export function primitiveGeometrySchema(type, limits, required = false) {
  const fields = Object.entries(geometryDefaults[type]).map(([key, value]) => {
    const range = tessellation[type]?.[key];
    const schema = range ? { type: 'integer', minimum: range[0], maximum: range[1] } : {
      ...number, maximum: limits.maxDimension,
      ...(type === 'cylinder' && key.startsWith('radius') ? { minimum: 0 } : { exclusiveMinimum: 0 }),
    };
    return [key, { ...schema, default: value }];
  });
  // Older saved cones predate configurable tessellation.
  const legacyOptional = type === 'cone' ? 'radialSegments' : null;
  return object(Object.fromEntries(fields), required ? fields.map(([key]) => key).filter(key => key !== legacyOptional) : []);
}

export function geometryIssue(type, geometry) {
  if (type === 'cylinder' && geometry.radiusTop === 0 && geometry.radiusBottom === 0) {
    return 'At least one cylinder radius must be positive.';
  }
  if (type === 'ring' && geometry.innerRadius >= geometry.outerRadius) {
    return 'The inner radius must be smaller than the outer radius.';
  }
  if (type === 'roundedBox' && geometry.radius > Math.min(geometry.width, geometry.height, geometry.depth) / 2) {
    return 'The corner radius must be at most half the shortest side.';
  }
  return null;
}

export function sceneOperations(limits) {
  const uniformScale = { type: 'number', exclusiveMinimum: 0, maximum: limits.maxScale };
  const scale = tuple(3, uniformScale);
  const transforms = {
    castShadow: boolean, bakeShadow: boolean, receiveShadow: boolean,
    name: { type: 'string', maxLength: 120 },
    position: { oneOf: [position, relativePosition(position)] },
    pivot: tuple(3, { type: 'number', minimum: -1e6, maximum: 1e6 }),
    rotation, scale, material: object(materialProperties), materialId: { type: 'string', minLength: 1, maxLength: 64 }, visible: boolean,
  };
  const id = { type: 'string', maxLength: 64 };
  const byId = object({ id }, ['id']);
  const label = { type: 'string', minLength: 1, maxLength: 120, pattern: '^(?!object-[0-9]+$)\\S(?:.*\\S)?$' };
  const reference = { type: 'string', minLength: 1, maxLength: 120 };
  const orientationInheritance = { enum: inheritanceModes };
  const parent = { oneOf: [
    object({ kind: { enum: ['group'] }, id: reference, orientationInheritance }, ['kind', 'id']),
    object({ kind: { enum: ['reference'] }, reference: { enum: parentReferences }, orientationInheritance }, ['kind', 'reference']),
  ] };
  const storedParent = { oneOf: parent.oneOf.map(schema => object(schema.properties,
    [...schema.required, 'orientationInheritance'])) };
  const localTransform = object({ position, rotation, scale: { oneOf: [uniformScale, scale] }, pivot: transforms.pivot });
  const groupSpec = { castShadow: boolean, receiveShadow: boolean, modelId: { type: 'string', pattern: '^[a-f0-9]{64}$' }, label, parent, position: transforms.position, pivot: transforms.pivot, rotation, scale: uniformScale, visible: boolean };
  const storedScale = tuple(3, { type: 'number', exclusiveMinimum: 0 });
  const group = object({ ...groupSpec, id, parent: storedParent, position, scale: { type: 'number', exclusiveMinimum: 0 }, type: { enum: ['group'] } },
    ['id', 'type', 'label', 'position', 'rotation', 'scale', 'visible']);
  const mesh = { type: { enum: ['mesh'] }, meshId: meshIdSchema };
  const count = { type: 'integer', minimum: 0, maximum: 1000000 };
  const instanceId = { type: 'integer', minimum: 1, maximum: 0xffffffff };
  const collection = { ...mesh, type: { enum: ['instanced'] }, instanceCount: count };
  const generator = { type: 'string', enum: ['scatter.v1'] };
  const surfaces = {
    walkable: { type: 'boolean', description: 'Support walking on upward faces. Defaults to false.' },
    collidable: { type: 'boolean', description: 'Block artificial walking through geometry. Defaults to false.' },
  };
  const describeObject = shape => object({
    ...transforms, overrides: object(materialProperties), id, parent: storedParent, scale: storedScale, ...shape, ...(shape === collection ? { generator } : surfaces), position, material: object(materialProperties, Object.keys(material)),
  }, ['id', ...Object.keys(shape), 'position', 'rotation', 'scale', 'material', 'visible']);
  const { name, position: placement, pivot, visible } = transforms;
  const emitterTransforms = { name, position: placement, pivot, visible, rotation, scale };
  const emitter = { type: { enum: ['particleEmitter'] } };
  const light = object({ ...emitterTransforms, id, type: { enum: ['light'] }, parent: storedParent,
    position, scale: storedScale, light: lightDefinition }, ['id', 'type', 'position', 'rotation', 'scale', 'visible', 'light']);
  const descriptor = { oneOf: [
    ...Object.keys(geometryDefaults).map(type => describeObject({ type: { enum: [type] }, geometry: primitiveGeometrySchema(type, limits, true) })),
    describeObject(mesh),
    describeObject(collection),
    group,
    light,
    object({ ...emitterTransforms, ...emitter, id, parent: storedParent, position, scale: storedScale, particles: particleDefinition },
      ['id', 'type', 'position', 'rotation', 'scale', 'visible', 'particles']),
  ] };

  const collectionDescriptor = describeObject(collection);
  const local = {
    position: tuple(3, { type: 'number', minimum: -1e6, maximum: 1e6 }),
    rotation, scale: tuple(3, { type: 'number', minimum: 2 ** -23, maximum: limits.maxScale }),
  };
  const batch = (items, maxItems = 1000) => ({ type: 'array', minItems: 1, maxItems, items });
  const rows = batch(object(local));
  const instance = object({ id: instanceId, ...local }, ['id', ...Object.keys(local)]);
  const changes = object({ id, instanceCount: count }, ['id', 'instanceCount']);
  const pagination = { type: 'integer', minimum: 0, maximum: 1000000 };
  const angleRange = tuple(2, { type: 'number', minimum: -360, maximum: 360 });
  const scaleRange = tuple(2, { type: 'number', minimum: 2 ** -23, maximum: limits.maxScale });
  const scatterFields = {
    seed: { type: 'integer', minimum: 0, maximum: 0xffffffff },
    density: { type: 'number', minimum: 0, maximum: 1e6 },
    rotationRanges: tuple(3, angleRange),
    scaleRanges: tuple(3, scaleRange),
    uniformScale: scaleRange,
    terrain: terrainPlacementSchema,
  };
  const positiveMeters = { type: 'number', exclusiveMinimum: 0, maximum: 1e6 };
  const recipe = { oneOf: [
    object({ ...scatterFields, area: tuple(2, positiveMeters) }, ['seed', 'area', 'density']),
    object({ ...scatterFields, radius: positiveMeters }, ['seed', 'radius', 'density']),
  ] };
  const members = batch(reference);
  const groupRef = object({ id: reference }, ['id']);
  const environment = { shadows: shadowSettings, floor: floorSchema, floorVisible: boolean, terrain: terrainSelection, sky: skySchema, viewDistance: viewDistanceSchema, fog: fogSchema };
  const overview = object(environment, Object.keys(environment));
  const hierarchyResult = object({ id, children: { type: 'array', items: id } }, ['id', 'children']);
  const shared = object({ id, name, material: object(materialProperties, Object.keys(material)) }, ['id', 'material']);
  const record = { type: 'object' };
  const fields = [...new Set(descriptor.oneOf.flatMap(schema => Object.keys(schema.properties)))];
  const query = object({
    subtree: reference, recursive: boolean, space: { enum: ['local', 'world'] },
    filter: object({ type: { enum: descriptor.oneOf.map(schema => schema.properties.type.enum[0]) },
      name, visible, material: object(materialProperties), materialId: id, meshId: meshIdSchema, castShadow: boolean, bakeShadow: boolean, receiveShadow: boolean, ...surfaces,
      behavior: { enum: ['navigation', 'physics', 'motion', 'pressable', 'volume', 'trigger', 'animation', 'control'] } }),
    fields: batch({ enum: fields }, fields.length), limit: { type: 'integer', minimum: 1, maximum: 1000 },
    cursor: { type: 'string', maxLength: 180 },
  });
  const page = object({ items: array(record), revision: id, space: { enum: ['local', 'world'] },
    source: { enum: ['savedScene'] }, next: { type: 'string' } }, ['items', 'revision', 'space', 'source']);
  const report = object({ blockedBy: array(record), removed: array(record), rewritten: array(record) }, ['removed', 'rewritten']);
  const sceneDescriptors = { type: 'array', items: descriptor };
  const summaryEntity = {
    id, type: string, name, parent: storedParent, label, childCount: nonnegativeInteger,
    instanceCount: count, generator, lightKind: { enum: ['hemisphere', 'directional', 'point'] },
  };
  const behaviorLink = (fields, optional = {}) =>
    array(object({ id, name: string, ...fields, ...optional }, ['id', ...Object.keys(fields)]));
  const triggerSource = object({
    type: string, event: string, hand: string, button: string, direction: { enum: [...stickDirections, 'rising', 'falling', 'either'] },
    owner: stateOwner, key: string, threshold: { type: 'number' }, volume: id, physics: id, navigation: id, motion: id, animation: id, targetCount: nonnegativeInteger, pressable: id,
    ...segment, geometry: { enum: ['physics'] }, sensors: boolean, mask: nonnegativeInteger, exclude: array(id), timer: string, scope: { enum: ['temporary', 'saved'] },
    intersection, cast: castFilter,
  }, ['type']);
  return {
    createMaterial: operation('material.create', 'Create shared material properties.', object({ name, material: object(materialProperties) }, ['material']), shared),
    updateMaterial: operation('material.update', 'Patch a shared material and all users atomically.', object({ id, name, material: object(materialProperties) }, ['id']), shared),
    getMaterial: operation('material.get', 'Read a shared material.', byId, shared),
    listMaterials: operation('material.list', 'List saved shared materials.', object(), array(shared)),
    deleteMaterial: operation('material.delete', 'Reject referenced materials unless inline is true.', object({ id, inline: boolean }, ['id']), object({ id, detached: array(id) }, ['id', 'detached'])),
    dependencies: operation('scene.dependencies', 'Read direct saved links in both directions with field paths.',
      object({ owner: stateOwner, id: reference, kind: { enum: ['entity', 'assembly', 'material', 'animation', 'path', 'trigger', 'volume', 'motion',
        'control', 'navigation', 'navMap', 'physics', 'pressable', 'timer', 'state', 'model', 'mesh', 'texture', 'sound', 'terrain', 'shadow', 'bake', 'environment', 'sync'] } }, ['id']),
      object({ inbound: array(record), outbound: array(record) }, ['inbound', 'outbound'])),
    clone: operation('scene.clone', 'Copy a subtree with a world offset. Share assets, optionally copy tracks and dependent behaviors.',
      object({ id: reference, label, offset: position, animations: boolean, behaviors: { enum: ['none', 'internal'] },
        externalReferences: { enum: ['preserve', 'reject'] } }, ['id']),
      object({ id, ids: record, external: array(string) }, ['id', 'ids', 'external'])),
    capabilities: operation('entity.capabilities', 'Resolve saved entity capabilities by ID or group label. Runtime availability is checked on use.',
      object({ id: reference }, ['id']), object({ id, source: { enum: ['savedScene'] },
        capabilities: object({ teleportable: { oneOf: [
          object({ supported: { enum: [true] }, provider: { enum: ['entity', 'navigation', 'physics'] } }, ['supported', 'provider']),
          object({ supported: { enum: [false] }, reason: string }, ['supported', 'reason']),
        ] } }, ['teleportable']) }, ['id', 'source', 'capabilities'])),
    summary: operation('scene.summary', 'Summarize the saved scene hierarchy, collections and behavior links. Nested ordinary entities are available through group.get and scene.get.',
      object(), object({
        source: { enum: ['savedScene'] },
        objectCount: nonnegativeInteger,
        entities: array(object(summaryEntity, ['id', 'type'])),
        navigation: behaviorLink({ target: id, mapId: id, profile: id }),
        navMaps: behaviorLink({ name: id, generation: nonnegativeInteger }),
        motions: behaviorLink({ target: id }),
        volumes: behaviorLink({ anchor: summaryAnchor }, { enabled: boolean, owner: stateOwner, querySets: array(id), propertyKeys: array(string) }),
        physics: behaviorLink({ target: id }),
        pressables: behaviorLink({ target: id }),
        triggers: behaviorLink({ source: triggerSource, actions: array(object({
          type: string, positionTarget: id, direction: object({ ref: { enum: ['contactNormal'] } }, ['ref']), conditionalCount: nonnegativeInteger, targets: array(id), pathId: id, soundId: id, channel: id, anchor: summaryAnchor, target: { oneOf: [string, object({ ref: { enum: ['self', 'matchedTarget'] } }, ['ref'])] }, scope: { enum: ['temporary', 'saved'] }, owner: actionOwner, stateKeys: array(string), stateRefs: array(object({ owner: actionOwner, key: string }, ['key'])), resetOwners: array(actionOwner),
        }, ['type'])) }, { conditionKeys: array(string), conditionRefs: array(object({ owner: actionOwner, key: string }, ['key'])) }),
        state: array(object({ owner: stateOwner, key: string, type: { enum: ['number', 'boolean', 'string'] } }, ['key', 'type'])),
        timers: behaviorLink({ autoStart: boolean, repeating: boolean }),
        controls: behaviorLink({ pressables: array(id), tracks: array(id) }, { drivesPlayer: boolean, thumbsticks: array(thumbstickAxis) }),
        animations: array(object({ id, targetId: id, property: string, pathId: id, playerId: id }, ['id', 'targetId', 'property'])),
      }, ['source', 'objectCount', 'entities', 'volumes', 'pressables', 'triggers', 'state', 'timers', 'controls', 'animations'])),
    createGroup: operation('group.create', 'Instantiate a stored GLB with modelId, create a labeled group from root entities or create an empty group. Position defaults to the center of the current world bounds or the origin.',
      object({ ...groupSpec, children: members }, ['label']), group),
    getGroup: operation('group.get', 'Read a group by label or ID and list its direct child IDs.',
      groupRef, object({ group, children: { type: 'array', items: id } }, ['group', 'children'])),
    setParent: operation('parent.set', 'Move distinct children together to a group, tracked reference or null (root). Preserve world placement by default. A localTransform patches local coordinates.',
      object({ parent: { oneOf: [...parent.oneOf, { type: 'null' }] }, children: members,
        preserve: { enum: ['local', 'world'] }, localTransform }, ['parent', 'children']), sceneDescriptors),
    ungroup: operation('group.ungroup', 'Delete the group and move its direct children to the scene root while keeping their current world pivot positions.',
      groupRef, hierarchyResult),
    createInstances: operation('instances.create', 'Create one collection with explicit local instances (default empty) or a seeded scatter recipe.',
      object({ ...transforms, parent, meshId: meshIdSchema, instances: rows, recipe }, ['meshId']), collectionDescriptor),
    replacePopulation: operation('instances.replace', 'Replace all rows with instances or a scatter recipe. Row IDs restart at 1.',
      { oneOf: [object({ id, recipe }, ['id', 'recipe']), object({ id, instances: { ...rows, minItems: 0 } }, ['id', 'instances'])] }, collectionDescriptor),
    addInstances: operation('instances.add', 'Append a JSON batch of local transforms and return the assigned stable ID range, inclusive. For large batches, POST packed little-endian Float32 transforms (position, quaternion, scale) to /instances/<id>/transforms.',
      object({ id, instances: rows }, ['id', 'instances']),
      object({ id, instanceCount: count, firstId: instanceId, lastId: instanceId }, ['id', 'instanceCount', 'firstId', 'lastId'])),
    updateInstances: operation('instances.update', 'Patch individual local transforms by stable ID.',
      object({ id, instances: batch(object({ id: instanceId, ...local }, ['id'])) }, ['id', 'instances']), changes),
    removeInstances: operation('instances.remove', 'Remove instances by stable ID.',
      object({ id, instanceIds: batch(instanceId) }, ['id', 'instanceIds']), changes),
    getInstances: operation('instances.get', 'Read collection metadata and a subset of transforms. Select by instanceIds or page in insertion order using offset and limit. With no selector, return metadata alone.',
      { oneOf: [
        byId,
        object({ id, instanceIds: batch(instanceId, 256) }, ['id', 'instanceIds']),
        object({ id, offset: pagination, limit: { type: 'integer', minimum: 1, maximum: 256 } }, ['id', 'limit']),
      ] },
      object({ collection: collectionDescriptor, recipe, instances: { type: 'array', items: instance } }, ['collection'])),
    create: operation('scene.create', 'Create a managed primitive, uploaded mesh, light or particleEmitter. Use the particles object for emission, motion, and appearance. The geometry schema lists dimensions and bounded tessellation controls for each primitive. For mesh, provide a meshId from POST /mesh/uploads. Omitted primitive dimensions use the schema defaults. Position defaults to [0,1.5,-2], rotation to identity, scale to [1,1,1], material to opaque white with roughness 0.5 and metalness 0, and visibility to true. Set material.doubleSided to render both faces or material.textureId to apply an uploaded color texture. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    { oneOf: [
      ...Object.keys(geometryDefaults).map(type => object({
        ...transforms, ...surfaces, parent, type: { enum: [type] }, geometry: primitiveGeometrySchema(type, limits),
      }, ['type'])),
      object({ ...transforms, ...surfaces, parent, ...mesh }, ['type', 'meshId']),
      object({ ...emitterTransforms, parent, type: { enum: ['light'] }, light: lightDefinition }, ['type', 'light']),
      object({ ...emitterTransforms, parent, ...emitter, particles: particlePatch }, ['type']),
    ] }, descriptor),
    update: operation('scene.update', 'Patch an entity by ID or group label. For an emitter, patch top-level fields of its particles configuration. For groups use label, visibility, and transform fields. Group scale is a positive number applied equally to all axes. Position is world-space by default. Use positionSpace:local for parent-local position arrays. Rotation and scale are parent-local. Set meshId to replace uploaded geometry or geometry to patch the current primitive’s dimensions or tessellation. Set pivot to a local point. Changing the pivot preserves visible placement unless position is supplied. Omitted fields and material fields retain their values. Set material.doubleSided to change face culling. Set material.textureId to a texture.list ID to apply a color texture or null to remove it. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    object({ id: reference, ...transforms, materialId: { oneOf: [transforms.materialId, { type: 'null' }] }, ...surfaces, scale: { oneOf: [uniformScale, scale] }, label, light: { type: 'object' }, particles: particlePatch, positionSpace: { enum: ['world', 'local'] }, meshId: meshIdSchema, geometry: {
      type: 'object', description: 'Nonempty patch validated against the current type’s geometry schema in scene.create.',
    } }, ['id']), descriptor),
    get: operation('scene.get', 'Read a managed entity by ID or group label. Transforms are parent-local.', object({ id: reference }, ['id']), descriptor),
    list: operation('scene.list', 'No parameters returns all authored objects. Filters, projection or pagination return a page. World transforms exclude animation and tracking.',
    query, { oneOf: [sceneDescriptors, page] }),
    delete: operation('scene.delete', 'Preview a cascade with preview:true. Supply revision to guard against stale previews. Groups require cascade:true for deletion.',
    object({ id: reference, preview: boolean, cascade: boolean, revision: id }, ['id']),
    { oneOf: [object({ id, deleted: boolean, deletedIds: array(id) }, ['id', 'deleted', 'deletedIds']), object({ id, revision: id, report }, ['id', 'revision', 'report'])] }),
    environment: operation('environment.get', 'Read saved floor, visibility, sky, terrain, view distance, fog and shadows.', object(), overview),
    environmentUpdate: operation('environment.update', 'Replace supplied environment sections together. Distances in meters. Null restores automatic clipping or disables fog. Fog start must precede end, within the viewing distance.', object(environment), overview),
    environmentReset: operation('environment.reset', 'Reset all settings or selected sections.', object({ sections: batch({ enum: Object.keys(environment) }, Object.keys(environment).length) }), overview),
    getLocomotion: operation('scene.getLocomotion', 'Read saved walking, smooth turning and optional immersive spawn settings.',
      object(), locomotionSchema),
    setLocomotion: operation('scene.setLocomotion', 'Patch walking, turning and the optional XYZ immersive spawn. Set spawn to null to restore the default spawn or locomotion to null to restore all defaults.',
      object({ locomotion: { oneOf: [object({ walking: object(walking), turning: object(turning), spawn: { oneOf: [worldPosition, { type: 'null' }] } }), { type: 'null' }] } }, ['locomotion']), locomotionSchema),
    clear: operation('scene.clear', 'Remove all managed objects, including lights, while preserving sky, floor and terrain.',
    object(), object({ removed: { type: 'integer' } }, ['removed'])),
  };
}

const deviceSchema = { oneOf: [
  object({ available: { enum: [false] }, position: { type: 'null' }, orientation: { type: 'null' } },
    ['available', 'position', 'orientation']),
  object({ available: { enum: [true] }, position: tuple(3), orientation: tuple(4),
    emulatedPosition: { type: 'boolean' } }, ['available', 'position', 'orientation', 'emulatedPosition']),
] };

export const poseOperation = operation('player.getPose',
    'Sample headset and controller grip poses on the next immersive frame in the scene world, including player locomotion from a local-floor reference. Timestamp is Unix epoch milliseconds at sampling. Unavailable devices have null transforms.',
    object(), object({
      timestamp: { type: 'integer' }, referenceSpace: { enum: ['local-floor'] },
      ...Object.fromEntries(devices.map(device => [device, deviceSchema])),
    }, ['timestamp', 'referenceSpace', ...devices]));

const parentPose = object({
  status: { enum: ['current', 'lastKnown', 'unavailable'] },
  position: { oneOf: [tuple(3), { type: 'null' }] },
  orientation: { oneOf: [tuple(4), { type: 'null' }] },
  yaw: { type: 'number' },
  sampledAt: { oneOf: [{ type: 'number' }, { type: 'null' }] },
}, ['status', 'position', 'orientation', 'yaw', 'sampledAt']);
export const parentSnapshotOperation = operation('player.getParentFrames',
  'Read the viewer frame used for parenting, including tracking status and sample timestamps.',
  object(), object({
    timestamp: { type: 'number' }, animationTime: { type: 'number' },
    ...Object.fromEntries(parentReferences.map(reference => [reference, parentPose])),
    pressableOffsets: { type: 'array', items: object({ id: { type: 'string' }, offset: tuple(3) }, ['id', 'offset']) },
    groupHeadings: { type: 'array', items: object({ id: { type: 'string' }, angle: { type: 'number' } }, ['id', 'angle']) },
  }, ['timestamp', 'animationTime', ...parentReferences, 'groupHeadings']));

export const markOperation = operation('player.getMarkedPosition', 'Read the confirmed world-space mark in meters.',
    object(), { oneOf: [
      object({ available: { enum: [true] }, position: tuple(3) }, ['available', 'position']),
      object({ available: { enum: [false] }, position: { type: 'null' } }, ['available', 'position']),
    ] });

const inputMode = object({ mode: { enum: ['default', 'admin'] } }, ['mode']);
export const inputModeOperations = [
  operation('input.getMode', 'Read the active controller input mode.', object(), inputMode),
  operation('input.setMode', 'Switch the active controller input mode.', inputMode, inputMode),
];

const stickAxis = { type: 'number', minimum: -1, maximum: 1 };
const stickReading = { oneOf: [
  object({ available: { enum: [false] } }, ['available']),
  object({ available: { enum: [true] }, x: stickAxis, y: stickAxis,
    pressed: { type: 'boolean' } }, ['available', 'x', 'y', 'pressed']),
] };
export const thumbsticksOperation = operation('input.getThumbsticks', 'Read the latest tracked XR thumbstick axes and click state.',
  object(), object({ left: stickReading, right: stickReading }, ['left', 'right']));

export const captureOperation = operation('diagnostics.capture', 'Start a PNG capture from the centered headset view or desktop camera.',
    object(), object({ captureId: { type: 'string' }, status: { enum: ['pending'] } }, ['captureId', 'status']));

const nullable = schema => ({ oneOf: [schema, { type: 'null' }] });
const readiness = {
  viewerVersion: nullable({ type: 'string' }), sceneLoaded: nullable(boolean),
  immersive: nullable(boolean), trackingAvailable: nullable(boolean), lastError: nullable({ type: 'string' }),
};
export const viewerStatus = operation('diagnostics.status', 'Sample viewer readiness.', object(),
  object(readiness, Object.keys(readiness)));
const statusFields = { serverVersion: { type: 'string' }, connected: boolean, ...readiness };
export const statusDiagnostic = operation(viewerStatus.name,
  'Report server version, viewer connection, scene readiness and immersive tracking. Unknown fields are null.',
  object(), object(statusFields, Object.keys(statusFields)));
