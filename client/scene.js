import * as THREE from 'three';
import { object, OperationError } from './operations.js';

export const devices = ['headset', 'leftController', 'rightController'];
const number = { type: 'number' };
const string = { type: 'string' };
const boolean = { type: 'boolean' };
export const tuple = (length, items = number) => ({ type: 'array', minItems: length, maxItems: length, items });
const position = tuple(3);
const rotation = tuple(4, { type: 'number', minimum: -1, maximum: 1 });
const rgb = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const unit = { type: 'number', minimum: 0, maximum: 1 };
const material = { color: rgb, roughness: unit, metalness: unit, opacity: unit };
const primitive = {
  box: { defaults: { width: 0.3, height: 0.3, depth: 0.3 }, build: g => new THREE.BoxGeometry(g.width, g.height, g.depth) },
  sphere: { defaults: { radius: 0.15 }, build: g => new THREE.SphereGeometry(g.radius, 24, 16) },
  cylinder: { defaults: { radiusTop: 0.15, radiusBottom: 0.15, height: 0.3 },
    build: g => new THREE.CylinderGeometry(g.radiusTop, g.radiusBottom, g.height, 24) },
  cone: { defaults: { radius: 0.15, height: 0.3 }, build: g => new THREE.ConeGeometry(g.radius, g.height, 24) },
  plane: { defaults: { width: 0.3, height: 0.3 }, build: g => new THREE.PlaneGeometry(g.width, g.height) },
};

export function registerScene(registry, scene, sampleTracking, limits, readMarkedPosition = () => null) {
  const managed = new Map();
  let nextId = 0;
  const dimensions = (type, required = false) => {
    const keys = Object.keys(primitive[type].defaults);
    return object(Object.fromEntries(keys.map(key => [key, {
      ...number, maximum: limits.maxDimension,
      ...(key.startsWith('radius') && type === 'cylinder' ? { minimum: 0 } : { exclusiveMinimum: 0 }),
      default: primitive[type].defaults[key],
    }])), required ? keys : []);
  };
  const scale = tuple(3, { type: 'number', exclusiveMinimum: 0, maximum: limits.maxScale });
  const transforms = {
    name: { type: 'string', maxLength: 120 },
    position: { oneOf: [position, object({
      relativeTo: { enum: [...devices, 'markedPosition'] }, offset: position,
    }, ['relativeTo', 'offset'])] },
    rotation, scale, material: object(material), visible: boolean,
  };
  const id = { type: 'string', maxLength: 64 };
  const byId = object({ id }, ['id']);
  const descriptor = { oneOf: Object.keys(primitive).map(type => object({
    ...transforms, id, type: { enum: [type] }, geometry: dimensions(type, true),
    position, material: object(material, Object.keys(material)),
  }, ['id', 'type', 'geometry', 'position', 'rotation', 'scale', 'material', 'visible'])) };

  function lookup(id) {
    const entry = managed.get(id);
    if (!entry) throw new OperationError('OBJECT_NOT_FOUND', 'No managed object has that ID. Use scene.list to find IDs.');
    return entry;
  }

  function prepare(changes, previous) {
    const { position: target, rotation: orientation, material: properties, ...rest } = changes;
    const data = { ...previous, ...rest };
    if (orientation) {
      const length = Math.hypot(...orientation);
      if (Math.abs(length - 1) > 0.001) {
        throw new OperationError('INVALID_PARAMETERS', 'Rotation must be a unit quaternion [x, y, z, w].');
      }
      data.rotation = orientation.map(component => component / length);
    }
    if (properties) {
      data.material = { ...data.material, ...properties };
      data.material.color = data.material.color.toLowerCase();
    }
    if (Array.isArray(target)) data.position = target;
    return data;
  }

  async function resolve(target, signal) {
    const offset = new THREE.Vector3().fromArray(target.offset);
    let referencePosition;
    if (target.relativeTo === 'markedPosition') {
      referencePosition = readMarkedPosition();
      if (!referencePosition) throw new OperationError('MARK_UNAVAILABLE', 'No spatial mark has been confirmed.');
    } else {
      const device = (await sampleTracking(signal))[target.relativeTo];
      if (!device.available) throw new OperationError('TRACKING_UNAVAILABLE', `${target.relativeTo} tracking is unavailable.`);
      referencePosition = device.position;
      offset.applyQuaternion(new THREE.Quaternion().fromArray(device.orientation));
    }
    const result = offset.add(new THREE.Vector3().fromArray(referencePosition)).toArray();
    if (!result.every(Number.isFinite)) throw new OperationError('INVALID_PARAMETERS', 'Resolved position must be finite.');
    return result;
  }

  function apply(mesh, data) {
    mesh.name = data.name ?? '';
    mesh.position.fromArray(data.position);
    mesh.quaternion.fromArray(data.rotation);
    mesh.scale.fromArray(data.scale);
    mesh.visible = data.visible;
    const surface = mesh.material;
    surface.color.set(data.material.color);
    surface.roughness = data.material.roughness;
    surface.metalness = data.material.metalness;
    surface.opacity = data.material.opacity;
    const transparent = surface.opacity < 1;
    if (surface.transparent !== transparent) {
      surface.transparent = transparent;
      surface.depthWrite = !transparent;
      surface.needsUpdate = true;
    }
  }

  function remove(id, { mesh }) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
    managed.delete(id);
  }

  registry.register('scene.create',
    'Create a managed box, sphere, cylinder, cone or plane. Omitted dimensions use the schema defaults. Position defaults to [0,1.5,-2], rotation to identity, scale to [1,1,1], material to opaque white with roughness 0.5 and metalness 0, and visibility to true. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    { oneOf: Object.keys(primitive).map(type => object({
      ...transforms, type: { enum: [type] }, geometry: dimensions(type),
    }, ['type'])) }, descriptor, async ({ type, geometry, ...changes }, signal) => {
      const spec = primitive[type];
      const size = { ...spec.defaults, ...geometry };
      if (type === 'cylinder' && size.radiusTop === 0 && size.radiusBottom === 0) {
        throw new OperationError('INVALID_PARAMETERS', 'At least one cylinder radius must be positive.');
      }
      const data = prepare(changes, {
        type, geometry: size, position: [0, 1.5, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
        material: { color: '#ffffff', roughness: 0.5, metalness: 0, opacity: 1 }, visible: true,
      });
      if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
      signal?.throwIfAborted();
      if (managed.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
      data.id = `object-${++nextId}`;
      const mesh = new THREE.Mesh(spec.build(size), new THREE.MeshStandardMaterial({
        side: type === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
      }));
      apply(mesh, data);
      scene.add(mesh);
      managed.set(data.id, { data, mesh });
      return data;
    });

  registry.register('scene.update', 'Patch a managed object by ID. Omitted fields and material fields retain their values. Relative positions resolve once. Device offsets are local meters and markedPosition offsets are world-space meters.',
    object({ id, ...transforms }, ['id']), descriptor, async ({ id, ...changes }, signal) => {
      prepare(changes, lookup(id).data);
      let target = changes.position;
      if (target && !Array.isArray(target)) target = await resolve(target, signal);
      signal?.throwIfAborted();
      const entry = lookup(id);
      const patch = target ? { ...changes, position: target } : changes;
      const data = prepare(patch, entry.data);
      apply(entry.mesh, data);
      entry.data = data;
      return data;
    });

  registry.register('scene.get', 'Read a managed object by public ID.', byId, descriptor, ({ id }) => lookup(id).data);
  registry.register('scene.list', 'List all managed objects with their public IDs and absolute world transforms.',
    object(), { type: 'array', items: descriptor }, () => [...managed.values()].map(({ data }) => data));
  registry.register('scene.delete', 'Remove one managed object and release its resources.',
    byId, object({ id, deleted: boolean }, ['id', 'deleted']), ({ id }) => {
      remove(id, lookup(id));
      return { id, deleted: true };
    });
  registry.register('scene.clear', 'Remove all managed objects while preserving the application environment.',
    object(), object({ removed: { type: 'integer' } }, ['removed']), () => {
      const removed = managed.size;
      for (const [id, entry] of managed) remove(id, entry);
      return { removed };
    });
}
