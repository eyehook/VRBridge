import * as THREE from 'three';
import { OperationError } from './operations.js';
import { createMeshCache } from './mesh-cache.js';
import { createTextureCache } from './texture-cache.js';
import { geometryDefaults, sceneOperations } from './api-schema.js';

const primitive = {
  box: g => new THREE.BoxGeometry(g.width, g.height, g.depth),
  sphere: g => new THREE.SphereGeometry(g.radius, 24, 16),
  cylinder: g => new THREE.CylinderGeometry(g.radiusTop, g.radiusBottom, g.height, 24),
  cone: g => new THREE.ConeGeometry(g.radius, g.height, 24),
  plane: g => new THREE.PlaneGeometry(g.width, g.height),
};

export function registerScene(registry, scene, sampleTracking, limits, readMarkedPosition = () => null) {
  const managed = new Map();
  const textures = createTextureCache();
  const meshes = createMeshCache();
  let nextId = 0;
  const definitions = sceneOperations(limits);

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
      if (data.material.textureId === null) delete data.material.textureId;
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

  function setTexture(mesh, texture) {
    if (mesh.material.map === texture) return;
    mesh.material.map = texture;
    mesh.material.needsUpdate = true;
  }

  function requireTextureCoordinates(geometry, textureId) {
    if (textureId && !geometry.hasAttribute('uv')) {
      throw new OperationError('INVALID_PARAMETERS', 'A mesh requires UV coordinates to use a color texture.');
    }
  }

  function remove(id, { mesh, texture, geometryAsset }) {
    mesh.removeFromParent();
    if (geometryAsset) geometryAsset.release();
    else mesh.geometry.dispose();
    mesh.material.dispose();
    texture?.release();
    managed.delete(id);
  }

  registry.registerDefinition(definitions.create, async ({ type, geometry, meshId, ...changes }, signal) => {
      const size = { ...geometryDefaults[type], ...geometry };
      if (type === 'cylinder' && size.radiusTop === 0 && size.radiusBottom === 0) {
        throw new OperationError('INVALID_PARAMETERS', 'At least one cylinder radius must be positive.');
      }
      const data = prepare(changes, {
        type, ...(meshId ? { meshId } : { geometry: size }), position: [0, 1.5, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
        material: { color: '#ffffff', roughness: 0.5, metalness: 0, opacity: 1 }, visible: true,
      });
      if (changes.position && !Array.isArray(changes.position)) data.position = await resolve(changes.position, signal);
      const texture = data.material.textureId && textures.acquire(data.material.textureId);
      const geometryAsset = meshId && meshes.acquire(meshId);
      try {
        const [map, uploadedGeometry] = await Promise.all([texture?.ready, geometryAsset?.ready]);
        signal?.throwIfAborted();
        if (uploadedGeometry) requireTextureCoordinates(uploadedGeometry, data.material.textureId);
        if (managed.size >= limits.maxObjects) throw new OperationError('OBJECT_LIMIT', 'The managed object limit has been reached.');
        data.id = `object-${++nextId}`;
        const mesh = new THREE.Mesh(uploadedGeometry ?? primitive[type](size), new THREE.MeshStandardMaterial({
          side: type === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
        }));
        apply(mesh, data);
        setTexture(mesh, map ?? null);
        scene.add(mesh);
        managed.set(data.id, { data, mesh, texture, geometryAsset });
        return data;
      } catch (error) {
        geometryAsset?.release();
        texture?.release();
        throw error;
      }
    });

  registry.registerDefinition(definitions.update, async ({ id, ...changes }, signal) => {
      const current = lookup(id).data;
      if (changes.meshId && current.type !== 'mesh') {
        throw new OperationError('INVALID_PARAMETERS', 'Geometry replacement requires a mesh object.');
      }
      prepare(changes, current);
      let target = changes.position;
      if (target && !Array.isArray(target)) target = await resolve(target, signal);
      const textureId = changes.material?.textureId;
      let texture = textureId ? textures.acquire(textureId) : undefined;
      let geometryAsset = changes.meshId ? meshes.acquire(changes.meshId) : undefined;
      try {
        const [map, geometry] = await Promise.all([texture?.ready, geometryAsset?.ready]);
        signal?.throwIfAborted();
        const entry = lookup(id);
        const patch = target ? { ...changes, position: target } : changes;
        const data = prepare(patch, entry.data);
        if (data.type === 'mesh') requireTextureCoordinates(geometry ?? entry.mesh.geometry, data.material.textureId);
        apply(entry.mesh, data);
        if (geometryAsset) {
          entry.mesh.geometry = geometry;
          entry.geometryAsset.release();
          entry.geometryAsset = geometryAsset;
          geometryAsset = undefined;
        }
        if (textureId !== undefined) {
          setTexture(entry.mesh, map ?? null);
          entry.texture?.release();
          entry.texture = texture;
          texture = undefined;
        }
        entry.data = data;
        return data;
      } finally {
        geometryAsset?.release();
        texture?.release();
      }
    });

  registry.registerDefinition(definitions.get, ({ id }) => lookup(id).data);
  registry.registerDefinition(definitions.list, () => [...managed.values()].map(({ data }) => data));
  registry.registerDefinition(definitions.delete, ({ id }) => {
      remove(id, lookup(id));
      return { id, deleted: true };
    });
  registry.registerDefinition(definitions.clear, () => {
      const removed = managed.size;
      for (const [id, entry] of managed) remove(id, entry);
      return { removed };
    });
}
