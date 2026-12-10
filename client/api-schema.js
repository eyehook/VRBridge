import { object } from './operations.js';

export const textureIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
export const meshIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const operation = (name, description, parameters, response) => ({ name, description, parameters, response });

export const devices = ['headset', 'leftController', 'rightController'];
const number = { type: 'number' };
const boolean = { type: 'boolean' };
export const tuple = (length, items = number) => ({ type: 'array', minItems: length, maxItems: length, items });
const position = tuple(3);
const rotation = tuple(4, { type: 'number', minimum: -1, maximum: 1 });
const rgb = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const unit = { type: 'number', minimum: 0, maximum: 1 };
const material = { color: rgb, roughness: unit, metalness: unit, opacity: unit };
const materialProperties = { ...material, doubleSided: boolean, textureId: { oneOf: [textureIdSchema, { type: 'null' }] } };
export const geometryDefaults = {
  box: { width: 0.3, height: 0.3, depth: 0.3 },
  sphere: { radius: 0.15 },
  cylinder: { radiusTop: 0.15, radiusBottom: 0.15, height: 0.3 },
  cone: { radius: 0.15, height: 0.3 },
  plane: { width: 0.3, height: 0.3 },
};

export function sceneOperations(limits) {
  const dimensions = (type, required = false) => {
    const keys = Object.keys(geometryDefaults[type]);
    return object(Object.fromEntries(keys.map(key => [key, {
      ...number, maximum: limits.maxDimension,
      ...(key.startsWith('radius') && type === 'cylinder' ? { minimum: 0 } : { exclusiveMinimum: 0 }),
      default: geometryDefaults[type][key],
    }])), required ? keys : []);
  };
  const scale = tuple(3, { type: 'number', exclusiveMinimum: 0, maximum: limits.maxScale });
  const transforms = {
    name: { type: 'string', maxLength: 120 },
    position: { oneOf: [position, object({
      relativeTo: { enum: [...devices, 'markedPosition'] }, offset: position,
    }, ['relativeTo', 'offset'])] },
    rotation, scale, material: object(materialProperties), visible: boolean,
  };
  const id = { type: 'string', maxLength: 64 };
  const byId = object({ id }, ['id']);
  const mesh = { type: { enum: ['mesh'] }, meshId: meshIdSchema };
  const count = { type: 'integer', minimum: 0, maximum: 1000000 };
  const instanceId = { type: 'integer', minimum: 1, maximum: 0xffffffff };
  const collection = { ...mesh, type: { enum: ['instanced'] }, instanceCount: count };
  const generator = { type: 'string', enum: ['scatter.v1'] };
  const describeObject = shape => object({
    ...transforms, id, ...shape, ...(shape === collection ? { generator } : {}), position, material: object(materialProperties, Object.keys(material)),
  }, ['id', ...Object.keys(shape), 'position', 'rotation', 'scale', 'material', 'visible']);
  const descriptor = { oneOf: [
    ...Object.keys(geometryDefaults).map(type => describeObject({ type: { enum: [type] }, geometry: dimensions(type, true) })),
    describeObject(mesh),
    describeObject(collection),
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
  const recipe = object({
    seed: { type: 'integer', minimum: 0, maximum: 0xffffffff },
    area: tuple(2, { type: 'number', exclusiveMinimum: 0, maximum: 1e6 }),
    density: { type: 'number', minimum: 0, maximum: 1e6 },
    rotationRanges: tuple(3, angleRange),
    scaleRanges: tuple(3, scaleRange),
    uniformScale: scaleRange,
  }, ['seed', 'area', 'density']);
  return {
    createScatter: operation('scatter.create', 'Scatter an uploaded mesh in a centered local XZ rectangle. Recipe area is [width,depth] in meters, density is instances per square meter, and seed is a uint32. Rotation ranges use XYZ Euler degrees. Use per-axis scaleRanges or a single uniformScale range.',
      object({ ...transforms, meshId: meshIdSchema, recipe }, ['meshId', 'recipe']), collectionDescriptor),
    updateScatter: operation('scatter.update', 'Replace the full recipe of a procedural collection and regenerate its instances.',
      object({ id, recipe }, ['id', 'recipe']), collectionDescriptor),
    getScatter: operation('scatter.get', 'Read the recipe and metadata of a procedural collection.',
      byId, object({ collection: collectionDescriptor, recipe }, ['collection', 'recipe'])),
    createInstances: operation('instances.create', 'Create a collection using an uploaded mesh and one shared material. Instance transforms are collection-local and default to identity. The collection position defaults to the world origin.',
      object({ ...transforms, meshId: meshIdSchema, instances: rows }, ['meshId']), collectionDescriptor),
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
      object({ collection: collectionDescriptor, instances: { type: 'array', items: instance } }, ['collection'])),
    create: operation('scene.create', 'Create a managed box, sphere, cylinder, cone, plane or mesh. For mesh, provide a meshId from POST /mesh/uploads. Omitted primitive dimensions use the schema defaults. Position defaults to [0,1.5,-2], rotation to identity, scale to [1,1,1], material to opaque white with roughness 0.5 and metalness 0, and visibility to true. Set material.doubleSided to render both faces or material.textureId to apply an uploaded color texture. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    { oneOf: [
      ...Object.keys(geometryDefaults).map(type => object({
        ...transforms, type: { enum: [type] }, geometry: dimensions(type),
      }, ['type'])),
      object({ ...transforms, ...mesh }, ['type', 'meshId']),
    ] }, descriptor),
    update: operation('scene.update', 'Patch a managed object or the overall transform of an instance collection by ID. Set meshId to replace uploaded geometry. Omitted fields and material fields retain their values. Set material.doubleSided to change face culling. Set material.textureId to a texture.list ID to apply a color texture or null to remove it. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    object({ id, ...transforms, meshId: meshIdSchema }, ['id']), descriptor),
    get: operation('scene.get', 'Read a managed object by public ID.', byId, descriptor),
    list: operation('scene.list', 'List all managed objects with their public IDs and absolute world transforms.',
    object(), { type: 'array', items: descriptor }),
    delete: operation('scene.delete', 'Remove one managed object and release its resources.',
    byId, object({ id, deleted: boolean }, ['id', 'deleted'])),
    clear: operation('scene.clear', 'Remove all managed objects while preserving the application environment.',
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

export const markOperation = operation('player.getMarkedPosition', 'Read the confirmed world-space mark in meters.',
    object(), { oneOf: [
      object({ available: { enum: [true] }, position: tuple(3) }, ['available', 'position']),
      object({ available: { enum: [false] }, position: { type: 'null' } }, ['available', 'position']),
    ] });

export const captureOperation = operation('diagnostics.capture', 'Start a PNG capture from the centered headset view or desktop camera.',
    object(), object({ captureId: { type: 'string' }, status: { enum: ['pending'] } }, ['captureId', 'status']));
