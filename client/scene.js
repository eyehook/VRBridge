import { createParticleRenderer } from './particle-renderer.js';
import { OperationError } from './operations.js';
import * as THREE from 'three';
import { createParentFrame } from './parenting.js';
import { createTransformEvaluator } from './animation.js';
import { createMeshCache } from './mesh-cache.js';
import { createTextureCache } from './texture-cache.js';

import { allocateInstances, applyInstances } from './instance-renderer.js';
import { instanceBytes } from './instance-format.js';

import { primitive } from './primitive.js';

const twoSidedPrimitives = new Set(['plane', 'circle', 'ring', 'teapot']);

export function createSceneRenderer(scene, referenceFrames = new Map()) {
  const managed = new Map();
  const errors = new Map();
  const emitters = new Map();
  let particleSession;
  const textures = createTextureCache();
  const meshes = createMeshCache();

  const evaluator = createTransformEvaluator();
  const animations = new Map();
  const byTarget = new Map();
  let clockOffset = 0;
  let animationTime = 0;

  function applyTransform(mesh, data, tracks, now, parentWorld) {
    evaluator.evaluate(data, tracks, now, parentWorld);
    mesh.position.copy(evaluator.geometryPosition(data.pivot));
    mesh.quaternion.copy(evaluator.rotation);
    mesh.scale.copy(evaluator.scale);
  }

  const noTracks = [];
  const evaluated = new Set();
  const worldPaths = new Set();
  const framed = new Set();
  const effectiveFrame = createParentFrame();
  const headings = new Map();

  function evaluateEntry(id, now) {
    if (evaluated.has(id)) return;
    const entry = managed.get(id);
    if (!entry) return;
    evaluated.add(id);
    const { mesh, data, frame } = entry;
    const relationship = data.parent;
    const parent = relationship?.kind === 'group' ? managed.get(relationship.id) : undefined;
    if (parent) evaluateEntry(relationship.id, now);
    entry.trackingStatus = parent?.trackingStatus ?? (relationship?.kind === 'reference'
      ? referenceFrames.get(relationship.reference)?.status ?? 'unavailable' : 'current');
    if (frame) {
      if (parent) {
        parent.mesh.updateWorldMatrix(true, false);
        effectiveFrame(parent.mesh.matrixWorld, relationship.orientationInheritance,
          parent.heading, frame.matrix, parent.data.pivot);
      } else {
        const reference = referenceFrames.get(relationship.reference);
        frame.visible = reference !== undefined && reference.status !== 'unavailable';
        if (frame.visible) {
          if (relationship.orientationInheritance === 'yaw') frame.matrix.copy(reference.yawMatrix);
          else if (relationship.orientationInheritance === 'none') {
            frame.matrix.identity().copyPosition(reference.matrix);
          } else frame.matrix.copy(reference.matrix);
        }
      }
      frame.matrixWorldNeedsUpdate = true;
    }
    entry.visible = mesh.visible && (parent ? parent.visible : !relationship || frame?.visible === true);
    if (frame && parent) frame.visible = parent.visible;
    const parentNode = frame ?? parent?.mesh;
    if (worldPaths.has(id)) parentNode?.updateWorldMatrix(true, false);
    const tracks = byTarget.get(id);
    if (tracks) applyTransform(mesh, data, tracks, now, parentNode?.matrixWorld);
  }

  function tickSceneOnly(frameTime = performance.now()) {
    const now = frameTime + clockOffset;
    animationTime = now;
    evaluated.clear();
    for (const id of framed) evaluateEntry(id, now);
    for (const id of byTarget.keys()) evaluateEntry(id, now);
    return now;
  }

  function tick(frameTime = performance.now()) {
    const now = tickSceneOnly(frameTime);
    for (const [id, entry] of emitters) {
      evaluateEntry(id, now);
      const status = entry.trackingStatus;
      entry.particles.tick(frameTime, status !== 'unavailable', status === 'current');
    }
  }

  function indexAnimations() {
    const oldTargets = [...byTarget.keys()];
    byTarget.clear();
    worldPaths.clear();
    for (const track of animations.values()) {
      let tracks = byTarget.get(track.targetId);
      if (!tracks) byTarget.set(track.targetId, tracks = []);
      tracks.push(track);
      if (track.path && (track.space === 'world' || track.orientation?.mode === 'upright')) worldPaths.add(track.targetId);
    }
    for (const id of oldTargets) {
      if (byTarget.has(id)) continue;
      const entry = managed.get(id);
      if (entry) applyTransform(entry.mesh, entry.data, noTracks, 0);
    }
  }

  function storeAnimation(track) {
    const previous = animations.get(track.id);
    if (track.path && previous?.path) {
      track = { ...track };
      for (const field of ['path', 'motion', 'orientation']) {
        if (JSON.stringify(track[field]) === JSON.stringify(previous[field])) track[field] = previous[field];
      }
    }
    animations.set(track.id, track);
  }

  function apply(mesh, data) {
    mesh.name = data.name ?? '';
    applyTransform(mesh, data, byTarget.get(data.id) ?? noTracks, performance.now() + clockOffset);
    mesh.visible = data.visible;
    const surface = mesh.material;
    surface.color.set(data.material.color);
    surface.roughness = data.material.roughness;
    surface.metalness = data.material.metalness;
    surface.opacity = data.material.opacity;
    const transparent = surface.opacity < 1;
    const doubleSided = data.material.doubleSided ?? twoSidedPrimitives.has(data.type);
    const side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    if (surface.transparent !== transparent || surface.side !== side) {
      surface.side = side;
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

  function remove(id) {
    errors.delete(id);
    const entry = managed.get(id);
    if (!entry) return;
    const { mesh, texture, geometryAsset } = entry;
    mesh.removeFromParent();
    entry.frame?.removeFromParent();
    framed.delete(id);
    headings.delete(id);
    managed.delete(id);
    if (entry.particles) {
      emitters.delete(id);
      entry.particles.dispose();
      return;
    }
    if (entry.data.type === 'group') return;
    if (mesh.isInstancedMesh) mesh.dispose();
    if (geometryAsset) geometryAsset.release();
    else mesh.geometry.dispose();
    mesh.material.dispose();
    texture?.release();
  }

  async function upsert(data, signal) {
    let entry = managed.get(data.id);
    if (data.type === 'particleEmitter') {
      if (!entry?.particles) {
        if (entry) remove(data.id);
        const mesh = new THREE.Group();
        entry = { mesh, particles: createParticleRenderer(mesh) };
        managed.set(data.id, entry);
        emitters.set(data.id, entry);
      }
      entry.particles.configure(data.particles);
      entry.data = data;
      entry.mesh.name = data.name ?? '';
      entry.mesh.visible = data.visible;
      applyTransform(entry.mesh, data, byTarget.get(data.id) ?? noTracks, performance.now() + clockOffset);
      return;
    }
    if (entry?.particles) {
      remove(data.id);
      entry = undefined;
    }
    if (data.type === 'group') {
      if (!entry) {
        entry = { mesh: new THREE.Group(), heading: {} };
        managed.set(data.id, entry);
      }
      entry.data = data;
      entry.mesh.name = data.label;
      entry.mesh.visible = data.visible;
      applyTransform(entry.mesh, data, byTarget.get(data.id) ?? noTracks, performance.now() + clockOffset);
      return;
    }
    if (entry && (entry.data.type !== data.type ||
        (data.geometry && Object.keys(data.geometry).some(key => data.geometry[key] !== entry.data.geometry[key])))) {
      remove(data.id);
      entry = undefined;
    }
    const textureId = data.material.textureId;
    const replaceTexture = textureId !== entry?.data.material.textureId;
    const texture = replaceTexture && textureId ? textures.acquire(textureId) : undefined;
    const geometryAsset = data.meshId && data.meshId !== entry?.data.meshId ? meshes.acquire(data.meshId) : undefined;
    try {
      const [map, uploadedGeometry] = await Promise.all([texture?.ready, geometryAsset?.ready]);
      signal?.throwIfAborted();
      if (entry) {
        if (geometryAsset) {
          entry.mesh.geometry = uploadedGeometry;
          if (entry.mesh.isInstancedMesh) {
            entry.mesh.boundingSphere = null;
            entry.mesh.boundingBox = null;
          }
          entry.geometryAsset.release();
          entry.geometryAsset = geometryAsset;
        }
        if (replaceTexture) {
          setTexture(entry.mesh, map ?? null);
          entry.texture?.release();
          entry.texture = texture;
        }
        apply(entry.mesh, data);
        entry.data = data;
      } else {
        const material = new THREE.MeshStandardMaterial();
        const instanced = data.type === 'instanced';
        const mesh = instanced ? allocateInstances(uploadedGeometry, material, Math.max(1, data.instanceCount))
          : new THREE.Mesh(uploadedGeometry ?? primitive[data.type](data.geometry), material);
        apply(mesh, data);
        setTexture(mesh, map ?? null);

        managed.set(data.id, {
          data, mesh, texture, geometryAsset,
          ...(instanced ? { ids: [], slots: new Map() } : {}),
        });
      }
      errors.delete(data.id);
    } catch (error) {
      texture?.release();
      geometryAsset?.release();
      if (signal?.aborted) return;
      console.warn('VRBridge could not render a scene object:', data.id, error);
      errors.set(data.id, error);
    }
  }

  function changeInstances(id, bytes, removed) {
    const entry = managed.get(id);
    if (!entry) return;
    const { mesh } = entry;
    // Treat a delta as a possible append. Updates to existing IDs do not consume slots.
    let needed = mesh.count;
    if (bytes) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let offset = 0; offset < bytes.byteLength; offset += instanceBytes) {
        if (!entry.slots.has(view.getUint32(offset, true))) needed++;
      }
    }
    if (needed > mesh.instanceMatrix.count) {
      const replacement = allocateInstances(mesh.geometry, mesh.material, Math.max(needed, mesh.instanceMatrix.count * 2));
      replacement.instanceMatrix.array.set(mesh.instanceMatrix.array.subarray(0, mesh.count * 16));
      apply(replacement, entry.data);
      mesh.parent?.add(replacement);
      mesh.removeFromParent();
      mesh.dispose();
      entry.mesh = replacement;
    }
    applyInstances(entry, bytes, removed);
  }

  function resetInstances(id) {
    const entry = managed.get(id);
    if (!entry?.slots) return;
    entry.ids.length = 0;
    entry.slots.clear();
    entry.mesh.count = 0;
    entry.mesh.boundingSphere = null;
    entry.mesh.boundingBox = null;
  }

  function interruptParticles() {
    for (const { particles } of emitters.values()) particles.interrupt();
  }

  function attach(id) {
    const entry = managed.get(id);
    if (!entry) return;
    const relationship = entry.data.parent;
    const group = relationship?.kind === 'group' ? managed.get(relationship.id) : undefined;
    if (relationship && (!group || relationship.orientationInheritance !== 'full')) {
      if (!entry.frame) {
        entry.frame = new THREE.Group();
        entry.frame.matrixAutoUpdate = false;
        entry.frame.visible = false;
        scene.add(entry.frame);
      }
      if (group && relationship.orientationInheritance === 'yaw') headings.set(relationship.id, group.heading);
      framed.add(id);
      if (entry.mesh.parent !== entry.frame) entry.frame.add(entry.mesh);
    } else {
      entry.frame?.removeFromParent();
      entry.frame = undefined;
      framed.delete(id);
      const target = group?.mesh ?? scene;
      if (entry.mesh.parent !== target) target.add(entry.mesh);
    }
  }

  async function render(message, signal) {
    signal?.throwIfAborted();
    switch (message.type) {
      case 'scene.snapshot': {
        const freshSession = message.particleSession !== particleSession;
        particleSession = message.particleSession;
        interruptParticles();
        animations.clear();
        for (const track of message.animations ?? []) animations.set(track.id, track);
        indexAnimations();
        const ids = new Set(message.objects.map(({ id }) => id));
        for (const id of new Set([...managed.keys(), ...errors.keys()])) {
          if (!ids.has(id)) remove(id);
        }
        for (const object of message.objects) {
          if (signal?.aborted) return;
          await upsert(object, signal);
          resetInstances(object.id);
        }
        const states = new Map((message.particlePlayback ?? []).map(state => [state.id, state]));
        for (const object of message.objects) {
          attach(object.id);
          const entry = emitters.get(object.id);
          entry?.particles.playback(states.get(object.id) ?? { paused: false, revision: 0 }, freshSession);
        }
        break;
      }
      case 'scene.particlePlayback':
        emitters.get(message.playback.id)?.particles.playback(message.playback);
        break;
      case 'scene.hierarchy':
        interruptParticles();
        for (const id of message.deleted) {
          remove(id);
          for (const track of byTarget.get(id) ?? noTracks) animations.delete(track.id);
          byTarget.delete(id);
        }
        for (const track of message.animations ?? []) animations.set(track.id, track);
        if (message.animations?.length) indexAnimations();
        for (const object of message.objects) {
          const entry = managed.get(object.id);
          if (entry && object.type !== 'group') {
            entry.data = object;
            applyTransform(entry.mesh, object, byTarget.get(object.id) ?? noTracks, performance.now() + clockOffset);
          } else await upsert(object, signal);
        }
        for (const object of message.objects) attach(object.id);
        break;
      case 'scene.upsert':
        if (message.object.type === 'group' || message.object.type === 'particleEmitter') interruptParticles();
        await upsert(message.object, signal);
        if (signal?.aborted) break;
        attach(message.object.id);
        if (message.resetInstances) resetInstances(message.object.id);
        if (message.instances) changeInstances(message.object.id, message.instances);
        break;
      case 'scene.instances':
        changeInstances(message.id, message.instances, message.removed);
        break;
      case 'scene.playback':
        interruptParticles();
        for (const { id, playback } of message.tracks) {
          const track = animations.get(id);
          if (track) animations.set(id, { ...track, playback });
        }
        indexAnimations();
        break;
      case 'scene.animations':
        interruptParticles();
        for (const id of message.deleted) animations.delete(id);
        for (const track of message.upsert) storeAnimation(track);
        indexAnimations();
        break;
      case 'scene.delete':
        remove(message.id);
        for (const track of byTarget.get(message.id) ?? noTracks) animations.delete(track.id);
        byTarget.delete(message.id);
        break;
      case 'scene.clear':
        for (const id of managed.keys()) remove(id);
        errors.clear();
        animations.clear();
        byTarget.clear();
        break;
    }
    tickSceneOnly();
    return errors.size;
  }
  return Object.assign(render, {
    tick, interruptParticles,
    particleStats(id) {
      const entry = emitters.get(id);
      if (!entry) throw new OperationError('OBJECT_NOT_FOUND', 'No particle emitter has that ID in the viewer.');
      return { id, ...entry.particles.stats() };
    },
    parentFrameSnapshot: () => ({
      animationTime,
      groupHeadings: [...headings].map(([id, heading]) => ({ id, angle: heading.angle ?? 0 })),
    }),
    setClockOffset: offset => { clockOffset = offset; },
  });
}
