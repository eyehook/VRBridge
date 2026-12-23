import { shadowPreview } from './shadow-preview.js';
import { defaultShadows } from './lighting-schema.js';
import { matchesProjection } from './shadow-format.js';
import { configureShadow, createShadowCache } from './shadows.js';
import { teleportable } from './capabilities.js';
import { createNavigation } from './nav-runtime.js';
import { createPhysics } from './physics.js';
import { animationDecoder } from './animation-assets.js';
import { createControls } from './control.js';
import { createParticleRenderer } from './particle-renderer.js';
import { OperationError } from './operations.js';
import { createPathEvaluator, samplePathMotion } from './path-animation.js';
import { resolveRide, validateAttachment } from './player-motion.js';
import { inspectTransformOperation, sceneLoadOperation } from './api-schema.js';
import * as THREE from 'three';
import { createParentFrame } from './parenting.js';
import { behaviorLiveOperations, isPlayerAction } from './behavior-schema.js';
import { createPressableRuntime } from './pressable.js';
import { createSoundRuntime } from './sound.js';
import { leaves } from './conditions.js';
import { stateId } from './scene-state.js';
import { createModelCache, instantiateModel } from './model.js';
import { createSpawning } from './spawning.js';
import { createBehaviorRuntime } from './behavior.js';
import { animationWeightSelection, completedBetween, playbackAt, controlPlayback, createTransformEvaluator,
  sampleClipChannel } from './animation.js';
import { indexPlayers, playerId } from './animation-player.js';
import { createMeshCache } from './mesh-cache.js';
import { createTextureCache } from './texture-cache.js';

import { allocateInstances, applyInstances } from './instance-renderer.js';
import { instanceBytes } from './instance-format.js';

import { primitive } from './primitive.js';

const twoSidedPrimitives = new Set(['plane', 'circle', 'ring', 'teapot']);
const errorReason = error => String(error?.message ?? error).slice(0, 512);

export function createSceneRenderer(scene, referenceFrames = new Map(), { createAudioContext, ground, terrain, setSky: updateSky, setView, textures = createTextureCache(), readMark, playerMotion, surfaces, setLocomotion } = {}) {
  const managed = new Map();
  const errors = new Map();
  const unavailableScatter = new Map();
  const emitters = new Map();
  const shadowCache = createShadowCache();
  const lights = new Map();
  const preview = shadowPreview(scene, managed);
  let shadows = defaultShadows;
  function setShadows(settings = defaultShadows) {
    shadows = settings;
    ground?.setReceiveShadow?.(settings.enabled && settings.floorReceives);
    terrain?.setReceiveShadow?.(settings.enabled && settings.terrainReceives);
    for (const { light, data, baked } of lights.values()) {
      configureShadow(light, shadows.enabled ? data.light.shadow : null, baked);
    }
  }
  const lightOrientation = new THREE.Quaternion();
  const shadowCenter = [], shadowDirection = [];
  const environment = new Map();
  let sceneLoaded = false, snapshotMs;
  let syncFailure;
  let particleSession, clearEpoch = 0;
  let floorVisible = true;
  const meshes = createMeshCache();
  const models = createModelCache();
  const controlledModels = new Set();

  const weightFades = new Map();
  const evaluator = createTransformEvaluator({ materialColor: true, trackWeight });
  const animations = new Map();
  let players = new Map();
  const byTarget = new Map();
  let clockOffset = 0;
  let animationTime = 0;
  let sampleTime = 0;

  const positions = new Map();
  const visibility = new Map();
  const emission = new Map();
  const runtimePlayback = new Map();
  const { decode, signature } = animationDecoder();
  const authoredPlayback = new Map();
  const authoredParticlePlayback = new Map();
  const pivotPoint = new THREE.Vector3();
  const inverseParent = new THREE.Matrix3();
  const localOffset = new THREE.Vector3();
  const zeroPivot = [0, 0, 0];
  const ridePaths = new Map();
  const sound = createSoundRuntime(resolveBehaviorAnchor, createAudioContext);
  const behavior = createBehaviorRuntime(scene, resolveBehaviorAnchor, applyAction, undefined,
    (...args) => spawning.observe(...args), source => physics.sight(source));
  const physics = createPhysics(managed, id => {
    const entry = managed.get(id);
    if (entry) {
      applyTransform(entry.mesh, entry.data, byTarget.get(id) ?? noTracks, animationTime, entry.mesh.parent?.matrixWorld);
      evaluated.delete(id);
    }
  }, resolveBehaviorAnchor);
  const navigation = createNavigation(scene, managed, resolveBehaviorAnchor, physics);
  let liveBehaviors = {};
  const pressables = createPressableRuntime(scene, referenceFrames);
  const controls = createControls(pressables, playerMotion);
  let pressableFrame;
  let particleFrameTime;
  let lastInteractionTime;
  let lastCompletionTime;

  let authored = {};
  const spawning = createSpawning(meshes, textures, installCopy, removeCopy, refreshCopies, models);

  function externalState(ref) {
    const key = stateId(ref.id, ref.owner);
    return authored.state?.find(row => stateId(row.id, row.owner) === key)?.generation;
  }

  function reconcileCopies(stateOnly = false) {
    let changed = false;
    for (const copy of spawning.live.values()) {
      const missing = copy.refs.find(ref => {
        const { kind, id } = ref;
        if (kind === 'state') return !ref.generation || externalState(ref) !== ref.generation;
        if (stateOnly) return false;
        // Geometry, textures, decoded sounds and clip tracks are retained locally.
        if (['mesh', 'model', 'texture', 'sound', 'clip'].includes(kind)) return false;
        if (kind === 'entity') return !managed.has(id);
        if (kind === 'animation') return !animations.has(id);
        if (kind === 'assembly') return !spawning.hasTemplate(id);
        if (kind === 'path') return !ridePaths.has(id);
        return !authored[kind]?.some(row => row.id === id);
      });
      if (!missing) continue;
      spawning.retire(copy.summary.id, 'dependencyChanged', missing.kind + ' ' + missing.id, true);
      changed = true;
    }
    if (changed && !stateOnly) refreshCopies();
  }

  function installCopy(copy, asset) {
    copy.refs = copy.refs.map(ref => ref.kind === 'state' ? { ...ref, generation: externalState(ref) } : ref);
    copy.releaseSounds = copy.refs.filter(ref => ref.kind === 'sound').map(ref => sound.retain(ref.id));
    for (const row of copy.behaviors.trigger ?? []) {
      for (const action of leaves(row.definition.actions)) {
        if (action.type === 'sound.play' && !sound.loaded(action.soundId)) throw new Error('Unavailable sound ' + action.soundId);
      }
    }
    for (const data of copy.nodes) {
      const group = data.type === 'group';
      const geometry = asset(data.meshId);
      const map = asset(data.material?.textureId);
      const mesh = group ? new THREE.Group() : new THREE.Mesh(
        geometry ?? primitive[data.type](data.geometry), new THREE.MeshStandardMaterial());
      managed.set(data.id, { data, mesh, heading: {}, ...(geometry && { geometryAsset: meshes.acquire(data.meshId) }),
        ...(map && { texture: textures.acquire(data.material.textureId) }) });
      if (group) {
        if (data.modelId) {
          const model = instantiateModel(asset(data.modelId), mesh, models.acquire(data.modelId));
          managed.get(data.id).model = model;
          model.shadows(data);
        }
        mesh.name = data.label;
        mesh.visible = data.visible;
        applyTransform(mesh, data, noTracks, animationTime);
      } else {
        apply(mesh, data);
        setTexture(mesh, map ?? null, data.material.emissiveUsesTexture);
        surfaces?.set(data, mesh);
      }
      attach(data.id);
    }
    for (const track of hydrateAnimations(copy.animations, {})) storeAnimation(track);
  }

  function removeCopy(copy) {
    sound.removeSpawn(copy.summary.id);
    for (const release of copy.releaseSounds ?? []) release();
    for (const track of copy.animations) forgetAnimation(track.id);
    for (const { id } of copy.nodes) {
      if (playerMotion?.attachment?.targetId === id) playerMotion.detach('targetRemoved');
      sound.removeAnchor(id);
      positions.delete(id);
      visibility.delete(id);
      evaluated.delete(id);
      remove(id);
    }
  }

  function refreshCopies(reset = false, edited) {
    const combined = {};
    for (const [kind, rows] of Object.entries(authored)) combined[kind] = [...rows];
    for (const copy of spawning.live.values()) {
      for (const [kind, rows] of Object.entries(copy.behaviors)) (combined[kind] ??= []).push(...rows);
    }
    liveBehaviors = combined;
    physics.sync(combined.physics, combined.gravitySettings, reset);
    pressables.sync(combined.pressable, reset);
    behavior.sync(combined, reset, edited);
    indexAnimations();
  }

  function syncBehaviors(definitions, reset, edited) {
    navigation.changed(reset, edited);
    authored = definitions ?? {};
    // Remove stale threshold sources before reading their baselines.
    reconcileCopies(true);
    for (const id of [...pressables.targets(), ...behavior.motions.keys()]) {
      const entry = managed.get(id);
      if (entry) applyTransform(entry.mesh, entry.data, noTracks, 0);
    }
    controls.sync(definitions?.control, reset, edited?.control);
    refreshCopies(reset, edited);
  }

  function resolveBehaviorAnchor(anchor) {
    if (anchor.ref === 'markedPosition') {
      const point = readMark?.();
      return point && new THREE.Matrix4().makeTranslation(...point);
    }
    if (anchor.ref !== 'entity') {
      const frame = referenceFrames.get(anchor.ref);
      return frame?.status === 'current' ? frame.matrix : null;
    }
    const entry = managed.get(anchor.id);
    if (!entry) return null;
    evaluateEntry(anchor.id, animationTime);
    if (entry.trackingStatus !== 'current') return null;
    entry.mesh.updateWorldMatrix(true, false);
    entry.behaviorFrame ??= new THREE.Matrix4();
    const matrix = entry.mesh.matrixWorld;
    return entry.behaviorFrame.copy(matrix).setPosition(
      pivotPoint.fromArray(entry.data.pivot ?? zeroPivot).applyMatrix4(matrix),
    );
  }

  const entity = id => managed.get(id)?.data;
  let held, interruption = null;
  const driveId = () => playerMotion?.attachment?.suspendWithPlayer?.animationId;

  function setPlayback(track, playback) {
    const player = players.get(playerId(track));
    runtimePlayback.set(player.id, playback);
    player.playback = playback;
    for (const channel of player.channels) channel.playback = playback;
  }

  // One native weight curve per transition. The wall clock is independent
  // of both actions (which may be paused, scrubbed or driven by distance).
  function trackWeight(track, now) {
    const fade = weightFades.get(track.id);
    return fade ? THREE.MathUtils.lerp(fade.from, fade.to, fade.curve.evaluate(now)[0]) : track.weight ?? 1;
  }

  function applyAnimationWeight(action, now) {
    const { selected, pairs } = animationWeightSelection(action, animations, players);
    const affected = pairs ? [...selected, ...pairs.map(pair => pair.from)] : selected;
    if (affected.some(track => controls.owns(track.id)) && (action.play || pairs)) {
      throw new OperationError('INVALID_PARAMETERS', 'Cannot restart a control-driven animation.');
    }
    if (affected.some(track => weightFades.get(track.id)?.end > now)) {
      throw new OperationError('INVALID_PARAMETERS', 'A selected channel is already blending.');
    }
    if (pairs?.some(({ from, to }) => trackWeight(from, now) !== 1 || trackWeight(to, now) !== 0)) {
      throw new OperationError('INVALID_PARAMETERS', 'A crossfade requires a fully weighted source and a zero-weight destination.');
    }
    if (action.play || pairs) {
      const track = selected[0];
      const restart = action.play || (action.restart ?? !players.get(playerId(track)).channels.some(row => row.path || row.drive));
      setPlayback(track, controlPlayback(track, restart ? 'restart' : 'resume', now).playback);
    }
    const end = now + (action.duration ?? 0) * 1000;
    // One wall-time ramp also covers paused and independently scrubbed actions.
    const curve = new THREE.LinearInterpolant([now, end], [0, 1], 1);
    affected.forEach((track, index) => {
      const from = trackWeight(track, now);
      const to = pairs ? Number(index < selected.length) : action.weight;
      weightFades.set(track.id, { from, to, start: now, end, curve });
    });
  }

  function inspectPlayer({ id }) {
    const player = players.get(id) ?? players.get(animations.get(id)?.playerId);
    if (!player) throw new OperationError('ANIMATION_NOT_FOUND', 'The player is unavailable in the viewer.');
    const now = animationTime || performance.now() + clockOffset;
    const tracks = player.channels;
    const first = tracks[0];
    const playback = playbackAt(first, now);
    const root = tracks.find(track => track.path);
    const profile = root ?? tracks.find(track => track.drive)?.drive;
    const route = {};
    if (profile) samplePathMotion(profile, playback, route);
    const routeSamples = new WeakMap();
    return {
      source: 'runtime', id: first.playerId ?? first.id, sampledAt: performance.timeOrigin + sampleTime,
      time: playback.time, status: playback.status,
      ...(profile ? { route: { segment: route.index, distance: route.distance, stationary: route.stationary } } : {}),
      channels: tracks.map(track => {
        const channel = sampleClipChannel(track, playback, routeSamples, {});
        const blend = weightFades.get(track.id);
        return { id: track.id, targetId: track.targetId, property: track.property, time: channel.time,
          weight: trackWeight(track, now), ...(channel.routed ? { phase: channel.phase, stopWeight: channel.stopWeight } : {}),
          ...(blend && blend.end > now ? { blend: { from: blend.from, to: blend.to, progress: Math.max(0, (now - blend.start) / (blend.end - blend.start)) } } : {}) };
      }),
    };
  }

  // Only undo our own pause. A subsequent explicit pause, edit or seek supersedes it.
  function syncSuspension(now, previous = now) {
    const id = interruption && driveId();
    if (!held && !id) return;
    if (held) {
      const track = animations.get(held.id);
      if (track?.playback === held.playback) {
        if (held.id === id) return;
        setPlayback(track, controlPlayback(track, 'resume', now).playback);
      }
      held = undefined;
    }
    const drive = animations.get(id);
    if (drive?.playback.status === 'playing' && !controls.owns(id)) {
      const { playback } = controlPlayback(drive, 'pause', previous);
      setPlayback(drive, playback);
      if (playback.status === 'paused') held = { id, playback };
    }
  }

  function inspectAttachment() {
    if (!playerMotion) throw new OperationError('PLAYER_UNAVAILABLE', 'The viewer has no player rig.');
    const seat = playerMotion.inspectSeat();
    const track = animations.get(driveId());
    const result = { source: 'runtime', ...seat, suspended: Boolean(track && interruption),
      suspensionReason: track ? interruption : null };
    if (track) {
      const state = playbackAt(track, animationTime);
      result.animationId = track.id;
      result.playback = state.status;
      if (track.path) {
        createPathEvaluator()(track, state, new THREE.Vector3(), new THREE.Quaternion(), null, result);
        result.speed = state.status === 'playing' ? Math.max(0, result.speed * track.speed) : 0;
      }
    }
    return result;
  }

  function projectionOwner(id) {
    for (const { data } of lights.values()) {
      if (data.light.shadow?.mode !== 'baked') continue;
      for (let o = data; o; o = o.parent?.kind === 'group' ? managed.get(o.parent.id)?.data : null) {
        if (o.id === id) return data.id;
      }
    }
  }

  function positionOwned(id) {
    return physics.owns(id) || navigation.owns(id) || behavior.motions.has(id) || pressables.get(id) ||
      byTarget.get(id)?.some(track => track.property === 'position');
  }

  function positionKey(data) {
    return JSON.stringify([data.position, data.parent, data.pivot, data.geometry, data.collidable, data.walkable]);
  }

  function place(entry, point, segment) {
    const { data, mesh } = entry;
    const id = data.id;
    const owner = point && projectionOwner(id);
    if (owner) throw new OperationError('POSITION_OWNED', 'Projection locked by baked light ' + owner);
    if (positionOwned(id)) throw new OperationError('POSITION_OWNED', 'Position already driven for ' + id);
    const previous = positions.get(id);
    if (point) {
      evaluateEntry(id, animationTime);
      if (entry.trackingStatus !== 'current') throw new OperationError('TRACKING_UNAVAILABLE', 'Parent tracking unavailable.');
      const local = mesh.parent.worldToLocal(localOffset.fromArray(point));
      const override = previous ?? { local: local.clone(), key: positionKey(data) };
      override.local.copy(local);
      override.segment = segment;
      positions.set(id, override);
    } else positions.delete(id);
    evaluated.clear();
    applyTransform(mesh, data, byTarget.get(id) ?? noTracks, animationTime);
    evaluateEntry(id, animationTime);
  }

  function placeSegment(entry, { fromController, position }) {
    const frame = resolveBehaviorAnchor({ ref: fromController });
    if (!frame) throw new OperationError('TRACKING_UNAVAILABLE', 'Controller grip is unavailable.');
    const origin = new THREE.Vector3().setFromMatrixPosition(frame);
    const end = new THREE.Vector3().fromArray(position);
    const direction = end.clone().sub(origin);
    const length = direction.length();
    if (length < 1e-6) throw new OperationError('INVALID_PARAMETERS', 'Segment endpoints must be distinct.');
    place(entry, origin.lerp(end, 0.5).toArray(), {
      rotation: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction.divideScalar(length)),
      depthScale: length / (entry.data.geometry?.depth ?? 0.3),
    });
  }

  function applyAction(action, batchTime = performance.now(), spawn) {
    const { type, target, value, time } = action;
    if (type.startsWith('navigation.')) return navigation.execute(action);
    if (type.startsWith('physics.')) {
      const result = physics.execute(action);
      evaluated.clear();
      return result;
    }
    if (type === 'assembly.spawn') return spawning.spawn(action, batchTime + clockOffset);
    if (type === 'spawn.despawn') return spawning.retire(target, spawn === target ? 'self' : 'explicit');
    if (type.startsWith('sound.')) return sound.execute(action, spawn);
    if (isPlayerAction(type)) {
      if (!playerMotion) throw new OperationError('PLAYER_UNAVAILABLE', 'The viewer has no player rig.');
      if (type === 'player.attach') {
        validateAttachment(action, entity, animations);
        if (controls.owns(action.suspendWithPlayer?.animationId)) {
          throw new OperationError('INVALID_PARAMETERS', 'Cannot suspend a controlled animation.');
        }
        const frame = resolveBehaviorAnchor({ ref: 'entity', id: action.targetId });
        if (!frame) throw new OperationError('OBJECT_NOT_FOUND', 'Seat is unavailable.');
        playerMotion.attach(action, frame);
      } else playerMotion.execute(resolveRide(action, ridePaths));
      syncSuspension(batchTime + clockOffset);
      evaluated.clear();
      return;
    }
    const [kind, operation] = type.split('.');
    if (type === 'animation.setWeight' || type === 'animation.crossfade') {
      applyAnimationWeight(action, batchTime + clockOffset);
      evaluated.clear();
      return;
    }
    if (kind === 'animation') {
      if (controls.owns(target)) throw new OperationError('INVALID_PARAMETERS', 'Seek the owning control instead.');
      const track = animations.get(target) ?? players.get(target)?.channels[0];
      if (!track) throw new OperationError('ANIMATION_NOT_FOUND', 'The target animation is unavailable.');
      if (operation === 'seek' && time > (track.duration ?? Infinity)) {
        throw new OperationError('INVALID_PARAMETERS', 'Seek time exceeds the track duration.');
      }
      const next = controlPlayback(track, operation, batchTime + clockOffset, time);
      setPlayback(track, next.playback);
      syncSuspension(batchTime + clockOffset);
      evaluated.clear();
      return;
    }
    const entry = managed.get(target);
    if (!entry || (kind === 'particles' && !entry.particles)) {
      throw new OperationError('OBJECT_NOT_FOUND', 'The action target is unavailable or has the wrong type.');
    }
    if (kind === 'model') {
      if (!entry.model) throw new OperationError('INVALID_PARAMETERS', 'Target must be a loaded model group.');
      entry.model.control.execute(action, batchTime);
      controlledModels.add(target);
      return;
    }
    if (type === 'entity.teleport') {
      const capability = teleportable(target, id => managed.get(id)?.data, animations, liveBehaviors);
      if (!capability.supported) throw new OperationError('POSITION_OWNED', 'Cannot teleport due to ' + capability.reason + '.');
      if (capability.provider === 'entity') return place(entry, action.position);
      if (capability.provider === 'navigation') navigation.teleport(target, action.position);
      else physics.teleport(target, action.position);
      evaluated.clear();
      evaluateEntry(target, animationTime);
      return;
    }
    if (type === 'entity.setPosition' || type === 'entity.resetPosition') return place(entry, action.position);
    if (type === 'entity.setSegment') return placeSegment(entry, action);
    if (kind === 'entity') {
      visibility.set(target, value);
      entry.mesh.visible = value;
    } else if (operation === 'burst') {
      return entry.particles.burst(action.count, action.position, particleFrameTime, action.direction);
    } else if (operation === 'setEnabled') {
      emission.set(target, value);
      entry.particles.configure({ ...entry.data.particles, enabled: value });
    } else {
      entry.particles.control(operation);
    }
  }

  function applyTransform(mesh, data, tracks, now, parentWorld) {
    if (data.modelId) managed.get(data.id)?.model?.evaluate(tracks, now, trackWeight, navigation.gait(data.id));
    evaluator.evaluate(data, tracks, now, parentWorld);
    controls.sample(tracks, evaluator);
    navigation.apply(data.id, evaluator);
    const override = positions.get(data.id);
    if (override) evaluator.position.copy(override.local);
    if (override?.segment) {
      evaluator.rotation.copy(override.segment.rotation);
      evaluator.scale.z = override.segment.depthScale;
    }
    if (!physics.owns(data.id)) {
      mesh.position.copy(evaluator.geometryPosition(data.pivot));
      mesh.quaternion.copy(evaluator.rotation);
    }
    mesh.scale.copy(evaluator.scale);
    if (data.material) mesh.material.color.copy(evaluator.color);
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
    const motion = behavior.motions.get(id);
    if (worldPaths.has(id) || motion) parentNode?.updateWorldMatrix(true, false);
    const tracks = byTarget.get(id);
    const pressable = pressables.get(id);
    if (tracks || pressable || motion || navigation.owns(id)) applyTransform(mesh, data, tracks ?? noTracks, now, parentNode?.matrixWorld);
    if (motion) {
      localOffset.copy(motion.offset);
      if (parentNode) localOffset.applyMatrix3(inverseParent.setFromMatrix4(parentNode.matrixWorld).invert());
      mesh.position.add(localOffset);
    }
    if (pressable) pressables.apply(pressable, mesh, data.pivot, entry.trackingStatus === 'current', pressableFrame);
    physics.refresh(id);
  }

  function tickSceneOnly(frameTime = performance.now()) {
    const now = frameTime + clockOffset;
    syncSuspension(now, animationTime || now);
    animationTime = now;
    sampleTime = frameTime;
    evaluated.clear();
    controls.placePlayer();
    const seat = playerMotion?.attachment;
    if (seat) {
      playerMotion.sampleSeat(resolveBehaviorAnchor({ ref: 'entity', id: seat.targetId }));
    }
    for (const id of pressables.targets()) evaluateEntry(id, now);
    if (pressableFrame) {
      const changed = controls.advance(pressableFrame.dt, pressableFrame.thumbsticks);
      if (changed) controls.placePlayer();
      // A controlled parent may already have been sampled for its pressable.
      // Re-evaluate it without sampling either hand a second time.
      pressableFrame = undefined;
      if (changed) {
        evaluated.clear();
        if (seat) playerMotion.sampleSeat(resolveBehaviorAnchor({ ref: 'entity', id: seat.targetId }));
      }
    }
    for (const id of navigation.targets()) evaluateEntry(id, now);
    for (const id of behavior.motions.keys()) evaluateEntry(id, now);
    for (const id of framed) evaluateEntry(id, now);
    for (const id of byTarget.keys()) evaluateEntry(id, now);
    for (const [id, entry] of lights) {
      evaluateEntry(id, now);
      const { mesh, light, data } = entry;
      light.visible = entry.visible;
      if (light.isPointLight) mesh.getWorldPosition(light.position);
      if (light.isDirectionalLight) {
        light.position.fromArray(data.light.direction)
          .applyQuaternion(mesh.getWorldQuaternion(lightOrientation));
        mesh.getWorldPosition(light.target.position);
        light.target.updateMatrixWorld();
        if (entry.baked) {
          light.position.normalize().toArray(shadowDirection);
          entry.compatible = matchesProjection(entry.baked.projection,
            light.target.position.toArray(shadowCenter), shadowDirection);
          light.castShadow = shadows.enabled && entry.compatible;
        }
        const distance = light.castShadow && !entry.baked ? data.light.shadow.maxDistance + light.shadow.camera.near : 1;
        light.position.multiplyScalar(-distance).add(light.target.position);
      }
    }
    return now;
  }

  const interactionFrame = { dt: 0, suspension: null };
  function tick(frameTime = performance.now(), controllerEvents = [], suspension = null, thumbsticks, rideInterruption = suspension) {
    if (spawning.begin(frameTime)) behavior.beginFrame(frameTime / 1000);
    interruption = rideInterruption === 'repositioned' ? null : rideInterruption;
    interactionFrame.dt = Math.max(0, (frameTime - (lastInteractionTime ?? frameTime)) / 1000);
    interactionFrame.suspension = suspension;
    interactionFrame.thumbsticks = suspension ? undefined : thumbsticks;
    lastInteractionTime = frameTime;
    pressableFrame = interactionFrame;
    const now = tickSceneOnly(frameTime);
    pressableFrame = undefined;
    particleFrameTime = frameTime;
    if (behavior.motions.size && behavior.advanceMotions(interactionFrame.dt)) tickSceneOnly(frameTime);
    if (navigation.advance(interactionFrame.dt)) tickSceneOnly(frameTime);
    physics.advance(interactionFrame.dt, behavior.collision);
    const previous = lastCompletionTime ?? now;
    lastCompletionTime = Math.max(previous, now);
    // Re-evaluate if a fired action changed transforms or visibility.
    if (behavior.evaluate(controllerEvents, true, pressables,
      id => !controls.owns(id) && completedBetween(animations.get(id), previous, now), frameTime / 1000, navigation.drain())) tickSceneOnly(frameTime);
    particleFrameTime = undefined;
    for (const id of controlledModels) evaluateEntry(id, now);
    for (const id of controlledModels) {
      const entry = managed.get(id);
      if (!entry?.model || !entry.model.control.apply(frameTime, resolveBehaviorAnchor)) controlledModels.delete(id);
    }
    pressables.finishFrame();
    sound.tick();
    for (const [id, entry] of emitters) {
      evaluateEntry(id, now);
      const status = entry.trackingStatus;
      entry.particles.tick(frameTime, status !== 'unavailable', status === 'current');
    }
  }

  // Inspect the existing render nodes without advancing clocks, controls or contacts.
  function inspectTransform({ id }) {
    const sample = { id, source: 'runtime', sampledAt: performance.timeOrigin + sampleTime };
    const unavailable = reason => ({ ...sample, available: false, reason, world: null });
    if (!sceneLoaded) return unavailable(syncFailure ?? 'No scene snapshot has been applied.');
    const entry = managed.get(id);
    if (!entry) return unavailable(errors.get(id)?.reason ?? 'Entity unavailable in viewer.');
    // Static descendants are not necessarily evaluated every tick. Their tracked
    // ancestor is, so read its status instead of relying on a cached child flag.
    let root = entry;
    while (root.data.parent?.kind === 'group') {
      root = managed.get(root.data.parent.id);
      if (!root) return unavailable('Missing parent in viewer.');
    }
    const tracking = root.data.parent ? root.trackingStatus : 'current';
    if (!tracking || tracking === 'unavailable') return unavailable('Parent tracking unavailable.');
    entry.mesh.updateWorldMatrix(true, false);
    const matrix = entry.mesh.matrixWorld;
    const position = pivotPoint.fromArray(entry.data.pivot ?? zeroPivot).applyMatrix4(matrix).toArray();
    return { ...sample, available: true, tracking,
      ...(positions.has(id) && { positionOverride: positions.get(id).local.toArray() }), world: { position, matrix: matrix.toArray() } };
  }

  function indexAnimations() {
    players = indexPlayers(animations.values());
    for (const id of runtimePlayback.keys()) if (!players.has(id)) runtimePlayback.delete(id);
    for (const player of players.values()) {
      player.playback = runtimePlayback.get(player.id) ?? player.playback;
      for (const channel of player.channels) channel.playback = player.playback;
    }
    controls.index();
    const oldTargets = [...byTarget.keys()];
    byTarget.clear();
    worldPaths.clear();
    for (const track of animations.values()) {
      let tracks = byTarget.get(track.targetId);
      if (!tracks) byTarget.set(track.targetId, tracks = []);
      tracks.push(controls.bind(track));
      if (track.translation || (track.path && (track.space === 'world' || track.orientation?.mode === 'upright'))) {
        worldPaths.add(track.targetId);
      }
    }
    for (const id of oldTargets) {
      if (byTarget.has(id)) continue;
      const entry = managed.get(id);
      if (entry) applyTransform(entry.mesh, entry.data, noTracks, 0);
    }
  }

  function forgetAnimation(id) {
    weightFades.delete(id);
    animations.delete(id);
    authoredPlayback.delete(id);
  }

  function hydrateAnimations(rows, paths) {
    const drives = new Map();
    const geometry = new Map();
    const motion = new Map();
    for (const track of animations.values()) {
      if (track.pathId) geometry.set(track.pathId, track.path);
      if (track.pathId && track.playerId) motion.set(track.playerId, track.motion);
    }
    return rows.map(track => {
      if (track.drive) {
        if (!drives.has(track.playerId)) drives.set(track.playerId, track.drive);
        return { ...track, drive: drives.get(track.playerId) };
      }
      if (!track.pathId || !paths) return track;
      const path = geometry.get(track.pathId) ?? ridePaths.get(track.pathId)?.path ?? paths[track.pathId];
      geometry.set(track.pathId, path);
      const profile = motion.get(track.playerId) ?? track.motion;
      if (track.playerId) motion.set(track.playerId, profile);
      return { ...track, path, motion: profile };
    });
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
    mesh.castShadow = data.castShadow ?? false;
    mesh.receiveShadow = data.receiveShadow ?? false;
    mesh.name = data.name ?? '';
    applyTransform(mesh, data, byTarget.get(data.id) ?? noTracks, performance.now() + clockOffset);
    mesh.visible = data.visible;
    const surface = mesh.material;
    surface.roughness = data.material.roughness;
    surface.metalness = data.material.metalness;
    surface.emissive.set(data.material.emissive ?? '#000000');
    surface.emissiveIntensity = data.material.emissiveIntensity ?? 1;
    surface.opacity = data.material.opacity;
    const transparent = surface.opacity < 1;
    const doubleSided = data.material.doubleSided ?? twoSidedPrimitives.has(data.type);
    const side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    const vertexColors = mesh.geometry.hasAttribute('color');
    if (surface.transparent !== transparent || surface.side !== side || surface.vertexColors !== vertexColors) {
      surface.vertexColors = vertexColors;
      surface.side = side;
      surface.transparent = transparent;
      surface.depthWrite = !transparent;
      surface.needsUpdate = true;
    }
  }

  function setTexture(mesh, texture, emissiveUsesTexture) {
    const emissiveMap = emissiveUsesTexture ? texture : null;
    if (mesh.material.map === texture && mesh.material.emissiveMap === emissiveMap) return;
    mesh.material.map = texture;
    mesh.material.emissiveMap = emissiveMap;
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
    surfaces?.remove(id);
    managed.delete(id);
    controlledModels.delete(id);
    if (entry.particles) {
      emitters.delete(id);
      entry.particles.dispose();
      return;
    }
    if (entry.light) {
      lights.delete(id);
      entry.light.removeFromParent();
      entry.light.dispose();
      entry.shadowLease?.release();
      return;
    }
    entry.model?.dispose();
    if (entry.data.type === 'group') return;
    if (mesh.isInstancedMesh) mesh.dispose();
    if (geometryAsset) geometryAsset.release();
    else mesh.geometry.dispose();
    mesh.material.dispose();
    texture?.release();
  }

  async function upsert(data, signal) {
    let entry = managed.get(data.id);
    if (data.light) {
      const { kind, color, skyColor, groundColor, intensity, range } = data.light;
      if (!entry) {
        const light = kind === 'point' ? new THREE.PointLight()
          : kind === 'directional' ? new THREE.DirectionalLight() : new THREE.HemisphereLight();
        entry = { mesh: new THREE.Group(), light };
        managed.set(data.id, entry);
        lights.set(data.id, entry);
        light.visible = false;
        scene.add(light);
      }
      entry.data = data;
      entry.mesh.name = data.name ?? '';
      entry.mesh.visible = data.visible;
      errors.delete(data.id);
      const assetId = data.light.shadow?.shadowId;
      if (entry.shadowId !== assetId) {
        entry.shadowLease?.release();
        entry.baked = entry.shadowId = entry.shadowLease = entry.compatible = undefined;
        if (assetId) {
          const lease = shadowCache.acquire(assetId);
          try {
            entry.baked = await lease.ready;
            entry.shadowLease = lease;
            entry.shadowId = assetId;
          } catch (error) {
            lease.release();
            errors.set(data.id, { kind: 'shadow', assetId, status: 'unavailable', reason: errorReason(error) });
          }
        }
      }
      configureShadow(entry.light, shadows.enabled ? data.light.shadow : null, entry.baked);
      entry.light.color.set(color ?? skyColor);
      entry.light.intensity = intensity;
      if (kind === 'hemisphere') entry.light.groundColor.set(groundColor);
      if (kind === 'point') entry.light.distance = range;
      applyTransform(entry.mesh, data, byTarget.get(data.id) ?? noTracks, performance.now() + clockOffset);
      return;
    }
    if (data.type === 'particleEmitter') {
      if (!entry?.particles) {
        if (entry) remove(data.id);
        const mesh = new THREE.Group();
        entry = { mesh, particles: createParticleRenderer(mesh) };
        managed.set(data.id, entry);
        emitters.set(data.id, entry);
      }
      entry.particles.configure(emission.has(data.id) ? { ...data.particles, enabled: emission.get(data.id) } : data.particles);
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
      if (entry && entry.data.modelId !== data.modelId) {
        remove(data.id);
        entry = undefined;
      }
      if (!entry) {
        entry = { mesh: new THREE.Group(), heading: {} };
        managed.set(data.id, entry);
      }
      entry.data = data;
      if (data.modelId && !entry.model) {
        const lease = models.acquire(data.modelId);
        try {
          const asset = await lease.ready;
          signal?.throwIfAborted();
          entry.model = instantiateModel(asset, entry.mesh, lease);
        } catch (error) {
          lease.release();
          throw error;
        }
      }
      entry.model?.shadows(data);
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
    const replaceTexture = textureId !== entry?.data.material.textureId || Boolean(textureId && !entry?.texture);
    const texture = replaceTexture && textureId ? textures.acquire(textureId) : undefined;
    const geometryAsset = data.meshId && data.meshId !== entry?.data.meshId ? meshes.acquire(data.meshId) : undefined;
    try {
      const [textureResult, uploadedGeometry] = await Promise.all([
        texture?.ready.then(map => ({ map }), error => ({ error })),
        geometryAsset?.ready,
      ]);
      signal?.throwIfAborted();
      const map = textureResult?.map;
      const textureError = textureResult?.error;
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
        setTexture(entry.mesh, replaceTexture ? map ?? null : entry.mesh.material.map, data.material.emissiveUsesTexture);
        if (replaceTexture) {
          entry.texture?.release();
          entry.texture = textureError ? undefined : texture;
        }
        apply(entry.mesh, data);
        entry.data = data;
      } else {
        const material = new THREE.MeshStandardMaterial();
        const instanced = data.type === 'instanced';
        const mesh = instanced ? allocateInstances(uploadedGeometry, material, Math.max(1, data.instanceCount))
          : new THREE.Mesh(uploadedGeometry ?? primitive[data.type](data.geometry), material);
        apply(mesh, data);
        setTexture(mesh, map ?? null, data.material.emissiveUsesTexture);

        managed.set(data.id, {
          data, mesh, texture: textureError ? undefined : texture, geometryAsset,
          ...(instanced ? { ids: [], slots: new Map() } : {}),
        });
      }
      surfaces?.set(data, managed.get(data.id).mesh);
      if (textureError) {
        texture.release();
        console.warn(`VRBridge texture ${textureId} unavailable for ${data.id}. Using the base material.`, textureError);
        errors.set(data.id, { kind: 'texture', assetId: textureId, status: 'fallback', reason: errorReason(textureError) });
      } else {
        errors.delete(data.id);
      }
    } catch (error) {
      texture?.release();
      geometryAsset?.release();
      if (signal?.aborted) return;
      if (geometryAsset) remove(data.id);
      console.warn('VRBridge could not render a scene object:', data.id, error);
      errors.set(data.id, {
        ...(geometryAsset ? { kind: 'mesh', assetId: data.meshId } : { kind: 'object' }),
        status: 'unavailable', reason: errorReason(error),
      });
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

  function restoreOverrides(id) {
    const entry = managed.get(id);
    if (!entry) return;
    if (visibility.has(id)) entry.mesh.visible = visibility.get(id);
  }

  function recordEnvironment(id, selection, kind, assetId, error) {
    const status = error ? 'fallback' : selection ? 'loaded' : 'default';
    const resources = assetId ? [{
      kind, assetId, status: error ? 'fallback' : 'loaded', ...(error ? { reason: errorReason(error) } : {}),
    }] : [];
    environment.set(id, { id, status, resources });
  }

  async function updateAppearance(apply, appearance, signal, label) {
    if (!apply) return;
    try {
      await apply(appearance, signal);
      recordEnvironment(label, appearance, 'texture', appearance?.textureId);
    } catch (error) {
      signal?.throwIfAborted();
      console.error(`VRBridge ${label} could not load:`, error);
      await apply(null, signal);
      recordEnvironment(label, appearance, 'texture', appearance?.textureId, error);
    }
  }

  async function updateTerrain(message, signal) {
    if (!terrain) return;
    const selection = message.terrain ?? null;
    try {
      await terrain.set(selection, message.terrainAsset, signal);
      recordEnvironment('terrain', selection, 'terrain', selection?.terrainId);
    } catch (error) {
      signal?.throwIfAborted();
      console.error('VRBridge terrain could not load:', error);
      await terrain.set(null, null, signal);
      recordEnvironment('terrain', selection, 'terrain', selection?.terrainId, error);
    }
    ground?.setVisible(floorVisible || environment.get('terrain')?.status === 'fallback');
  }

  function sceneLoad() {
    const objects = [];
    if (sceneLoaded) {
      for (const id of new Set([...managed.keys(), ...errors.keys(), ...unavailableScatter.keys()])) {
        const entry = managed.get(id);
        const issue = errors.get(id);
        const terrainId = unavailableScatter.get(id);
        const resources = [];
        if (entry?.baked) resources.push({ kind: 'shadow', assetId: entry.shadowId, status: 'loaded',
          compatibility: entry.compatible === false ? 'incompatible' : 'compatible',
          ...(entry.compatible === false ? { reason: 'Incompatible evaluated light pose. Shadow suppressed.' } : {}) });
        if (entry?.geometryAsset) resources.push({ kind: 'mesh', assetId: entry.data.meshId, status: 'loaded' });
        if (entry?.texture) resources.push({ kind: 'texture', assetId: entry.data.material.textureId, status: 'loaded' });
        if (issue) resources.push(issue);
        if (terrainId) resources.push({
          kind: 'scatter', assetId: terrainId, status: 'unavailable',
          reason: 'Scatter placement is unavailable. Restore the terrain asset or replace the scatter recipe.',
        });
        objects.push({ id, status: terrainId ? 'unavailable' : issue?.status ?? 'loaded', resources });
      }
    }
    const assets = sound.assets();
    return {
      ...(sceneLoaded && assets.length ? { sounds: assets.map(({ soundId, ...row }) => ({ kind: 'sound', assetId: soundId, ...row })) } : {}),
      ...(sceneLoaded ? { snapshotMs } : {}),
      source: 'viewer', available: sceneLoaded, objects, environment: sceneLoaded ? [...environment.values()] : [],
      ...(!sceneLoaded ? { reason: syncFailure ?? 'The viewer has not applied a scene snapshot.' } : {}),
    };
  }

  // Hold cache leases until all edits have been installed. Once resources
  // settle, the remaining promises drain before the next animation frame.
  async function transaction({ changes, instances }, signal) {
    const leases = [];
    let offset = 0;
    const terrainChange = changes.findLast(change => change.type === 'scene.terrain');
    try {
      for (const change of changes) {
        if (change.length) {
          change.instances = instances.subarray(offset, offset + change.length);
          offset += change.length;
        }
        const texture = change.object?.material?.textureId ?? change.floor?.textureId ?? change.sky?.textureId;
        if (texture) leases.push(textures.acquire(texture));
        if (change.object?.meshId) leases.push(meshes.acquire(change.object.meshId));
      }
      if (offset !== (instances?.byteLength ?? 0)) throw new Error('Incomplete transaction payload.');
      await Promise.allSettled(leases.map(lease => lease.ready));
      signal?.throwIfAborted();
      // Terrain builds tiles off scene and swaps them only when ready.
      if (terrainChange) await updateTerrain(terrainChange, signal);
      signal?.throwIfAborted();
      for (const change of changes) {
        if (change.type !== 'scene.terrain') await render(change, signal, true);
      }
    } finally {
      for (const lease of leases) lease.release();
    }
  }

  async function render(message, signal, staging = false) {
    signal?.throwIfAborted();
    const start = message.type === 'scene.snapshot' ? performance.now() : 0;
    if (!staging) message = decode(message);
    switch (message.type) {
      case 'scene.transaction':
        await transaction(message, signal);
        break;
      case 'scene.path':
        if (message.added) ridePaths.set(message.added.id, message.added);
        if (message.deleted) ridePaths.delete(message.deleted);
        break;
      case 'scene.sounds':
        await sound.sync(message.sounds, signal);
        break;
      case 'scene.assemblies':
        await spawning.load(message, signal);
        break;
      case 'scene.snapshot': {
        preview.clear();
        await spawning.load(message, signal);
        const freshSession = message.particleSession !== particleSession || (message.clearEpoch ?? 0) !== clearEpoch;
        clearEpoch = message.clearEpoch ?? 0;
        if (freshSession) {
          spawning.reset();
          sound.reset();
        }
        await sound.sync(message.sounds ?? [], signal);
        signal?.throwIfAborted();
        ridePaths.clear();
        for (const [id, path] of Object.entries(message.paths ?? {})) ridePaths.set(id, { path });
        setLocomotion?.(message.locomotion);
        particleSession = message.particleSession;
        interruptParticles();
        if (freshSession) {
          lastCompletionTime = undefined;
          playerMotion?.stop();
          positions.clear();
          visibility.clear();
          emission.clear();
          for (const id of controlledModels) managed.get(id)?.model?.control.reset();
          controlledModels.clear();
          runtimePlayback.clear();
          weightFades.clear();
          authoredPlayback.clear();
          authoredParticlePlayback.clear();
          animations.clear();
        }
        const incoming = hydrateAnimations(message.animations ?? [], message.paths);
        const survivors = [];
        for (const copy of spawning.live.values()) {
          for (const track of copy.animations) survivors.push(animations.get(track.id));
        }
        animations.clear();
        for (const track of incoming) {
          const definition = signature(track);
          if (authoredPlayback.get(track.id) !== definition) runtimePlayback.delete(playerId(track));
          authoredPlayback.set(track.id, definition);
          animations.set(track.id, track);
        }
        for (const track of survivors) animations.set(track.id, track);
        for (const id of weightFades.keys()) if (!animations.has(id)) weightFades.delete(id);
        for (const id of authoredPlayback.keys()) if (!animations.has(id)) authoredPlayback.delete(id);
        indexAnimations();
        const ids = new Set(message.objects.map(({ id }) => id));
        for (const copy of spawning.live.values()) for (const node of copy.nodes) ids.add(node.id);
        for (const id of new Set([...managed.keys(), ...errors.keys()])) {
          if (!ids.has(id)) {
            visibility.delete(id);
            emission.delete(id);
            authoredParticlePlayback.delete(id);
            sound.removeAnchor(id);
            remove(id);
          }
        }
        for (const object of message.objects) {
          if (signal?.aborted) return;
          const previous = managed.get(object.id)?.data;
          if (previous?.visible !== object.visible) visibility.delete(object.id);
          if (previous?.particles?.enabled !== object.particles?.enabled) emission.delete(object.id);
          await upsert(object, signal);
          restoreOverrides(object.id);
          resetInstances(object.id);
        }
        unavailableScatter.clear();
        for (const { id, terrainId } of message.unavailableScatter ?? []) unavailableScatter.set(id, terrainId);
        const states = new Map((message.particlePlayback ?? []).map(state => [state.id, state]));
        for (const object of message.objects) {
          attach(object.id);
          const entry = emitters.get(object.id);
          if (!entry) continue;
          const authored = states.get(object.id) ?? { paused: false, revision: 0 };
          const signature = JSON.stringify(authored);
          if (authoredParticlePlayback.get(object.id) !== signature) entry.particles.playback(authored, freshSession);
          authoredParticlePlayback.set(object.id, signature);
        }
        syncBehaviors(message.behaviors, freshSession);
        setView?.(message);
        setShadows(message.shadows);
        floorVisible = message.floorVisible ?? true;
        ground?.setVisible(floorVisible);
        await updateAppearance(updateSky, message.sky ?? null, signal, 'sky');
        await updateAppearance(ground?.setAppearance, message.floor ?? null, signal, 'floor');
        if (ground) terrain?.setMaterial(ground.material);
        await updateTerrain(message, signal);
        break;
      }
      case 'scene.locomotion':
        setLocomotion?.(message.locomotion);
        break;
      case 'scene.shadows':
        setShadows(message.shadows);
        break;
      case 'scene.view':
        setView?.(message);
        break;
      case 'scene.sky':
        await updateAppearance(updateSky, message.sky, signal, 'sky');
        break;
      case 'scene.terrain':
        await updateTerrain(message, signal);
        break;
      case 'scene.floorVisibility':
        floorVisible = message.visible;
        ground?.setVisible(floorVisible || environment.get('terrain')?.status === 'fallback');
        break;
      case 'scene.floor':
        await updateAppearance(ground?.setAppearance, message.floor, signal, 'floor');
        if (ground) terrain?.setMaterial(ground.material);
        break;
      case 'scene.behaviors':
        syncBehaviors(message.behaviors, false, message.edited);
        break;
      case 'scene.particlePlayback':
        authoredParticlePlayback.set(message.playback.id, JSON.stringify(message.playback));
        emitters.get(message.playback.id)?.particles.playback(message.playback);
        break;
      case 'scene.hierarchy':
        interruptParticles();
        for (const id of message.deleted) {
          unavailableScatter.delete(id);
          visibility.delete(id);
          emission.delete(id);
          authoredParticlePlayback.delete(id);
          sound.removeAnchor(id);
          remove(id);
          for (const track of byTarget.get(id) ?? noTracks) forgetAnimation(track.id);
          byTarget.delete(id);
        }
        for (const track of message.animations ?? []) {
          authoredPlayback.set(track.id, signature(track));
          storeAnimation(track);
        }
        if (message.animations?.length) indexAnimations();
        for (const object of message.objects) {
          const entry = managed.get(object.id);
          if (entry && object.type !== 'group') {
            entry.data = object;
            applyTransform(entry.mesh, object, byTarget.get(object.id) ?? noTracks, performance.now() + clockOffset);
          } else await upsert(object, signal);
        }
        for (const object of message.objects) {
          attach(object.id);
          restoreOverrides(object.id);
        }
        break;
      case 'scene.upsert':
        if (message.object.type === 'group' || message.object.type === 'particleEmitter') interruptParticles();
        if (message.behaviorProperties?.position) positions.delete(message.object.id);
        if (message.behaviorProperties?.visible) visibility.delete(message.object.id);
        if (message.behaviorProperties?.emission) emission.delete(message.object.id);
        await upsert(message.object, signal);
        restoreOverrides(message.object.id);
        if (signal?.aborted) break;
        attach(message.object.id);
        if (message.resetInstances) {
          unavailableScatter.delete(message.object.id);
          resetInstances(message.object.id);
        }
        if (message.instances) changeInstances(message.object.id, message.instances);
        break;
      case 'scene.instances':
        changeInstances(message.id, message.instances, message.removed);
        break;
      case 'scene.playback':
        interruptParticles();
        for (const { id, playback } of message.players) {
          const player = players.get(id);
          if (!player) continue;
          runtimePlayback.delete(id);
          player.playback = playback;
          for (const channel of player.channels) {
            channel.playback = playback;
            authoredPlayback.set(channel.id, signature(channel));
          }
        }
        break;
      case 'scene.animations':
        interruptParticles();
        for (const id of message.deleted) forgetAnimation(id);
        for (const track of hydrateAnimations(message.upsert, message.paths)) {
          runtimePlayback.delete(playerId(track));
          authoredPlayback.set(track.id, signature(track));
          storeAnimation(track);
        }
        indexAnimations();
        break;
      case 'scene.delete':
        unavailableScatter.delete(message.id);
        visibility.delete(message.id);
        emission.delete(message.id);
        authoredParticlePlayback.delete(message.id);
        sound.removeAnchor(message.id);
        remove(message.id);
        for (const track of byTarget.get(message.id) ?? noTracks) forgetAnimation(track.id);
        byTarget.delete(message.id);
        break;
      case 'scene.clear':
        preview.clear();
        clearEpoch = message.clearEpoch ?? clearEpoch;
        spawning.reset();
        await spawning.load({}, signal);
        sound.reset();
        ridePaths.clear();
        unavailableScatter.clear();
        playerMotion?.stop();
        syncBehaviors({}, true);
        positions.clear();
        visibility.clear();
        emission.clear();
        runtimePlayback.clear();
        weightFades.clear();
        authoredPlayback.clear();
        authoredParticlePlayback.clear();
        for (const id of managed.keys()) remove(id);
        errors.clear();
        animations.clear();
        players.clear();
        byTarget.clear();
        break;
    }
    if (staging) return;
    reconcileCopies();
    for (const id of await navigation.sync(authored, signal)) {
      const entry = managed.get(id);
      if (entry) applyTransform(entry.mesh, entry.data, byTarget.get(id) ?? noTracks, animationTime);
    }
    for (const [id, override] of positions) {
      const entry = managed.get(id);
      if (!entry || positionOwned(id) || projectionOwner(id) || override.key !== positionKey(entry.data)) {
        positions.delete(id);
        if (entry) applyTransform(entry.mesh, entry.data, byTarget.get(id) ?? noTracks, animationTime);
      }
    }
    const seat = playerMotion?.attachment;
    if (seat) {
      try {
        validateAttachment(seat, entity, animations);
        if (controls.owns(driveId())) playerMotion.detach('driveControlled');
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        playerMotion.detach(error.code);
      }
    }
    tickSceneOnly();
    physics.sync(liveBehaviors.physics, liveBehaviors.gravitySettings, false);
    if (message.type === 'scene.snapshot' && !signal?.aborted) {
      snapshotMs = performance.now() - start;
      sceneLoaded = true;
      syncFailure = undefined;
    }
    return navigation.failures() + sound.failureCount + errors.size + [...unavailableScatter.keys()].filter(id => !errors.has(id)).length +
      [...environment.values()].filter(({ status }) => status === 'fallback').length;
  }
  return Object.assign(render, {
    tick, interruptParticles, activateAudio: sound.activate,
    sceneSyncFailed(error) {
      sceneLoaded = false;
      syncFailure = errorReason(error);
    },
    readiness: () => ({ sceneLoaded, lastError: syncFailure ?? null }),
    shadowAdmin: preview.admin,
    registerDiagnostics(registry) {
      preview.register(registry);
      registry.registerDefinition(sceneLoadOperation, sceneLoad);
      registry.registerDefinition(inspectTransformOperation, inspectTransform);
    },
    registerBehaviors(registry) {
      registry.registerDefinition(behaviorLiveOperations.inspectAttachment, inspectAttachment);
      controls.register(registry);
      behavior.register(registry);
      registry.registerDefinition(behaviorLiveOperations.spawnStats, () => ({
        ...spawning.stats(), registrations: { ...behavior.registrations(), nodes: managed.size, animations: animations.size },
      }));
      registry.registerDefinition(behaviorLiveOperations.spawnList, spawning.list);
      registry.registerDefinition(behaviorLiveOperations.spawnInspect, params => spawning.inspect(params, behavior.read));
      registry.registerDefinition(behaviorLiveOperations.inspectSound, sound.inspect);
      registry.registerDefinition(behaviorLiveOperations.inspectAnimation, inspectPlayer);
      registry.registerDefinition(behaviorLiveOperations.inspectPose, ({ id }) => {
        const model = managed.get(id)?.model;
        if (!model) throw new OperationError('OBJECT_NOT_FOUND', 'No loaded model group has that ID.');
        return model.control.inspect(id);
      });
      navigation.register(registry);
      registry.registerDefinition(behaviorLiveOperations.raycast, params => physics.cast(params));
      registry.registerDefinition(behaviorLiveOperations.raycastAll, params => physics.cast(params, true));
      registry.registerDefinition(behaviorLiveOperations.shapeCast, params => physics.cast(params));
      registry.registerDefinition(behaviorLiveOperations.inspectPhysics, ({ id }) => physics.inspect(id));
      registry.registerDefinition(behaviorLiveOperations.physicsStats, physics.stats);
      registry.registerDefinition(behaviorLiveOperations.inspectPressable, ({ id }) => pressables.inspect(id));
    },
    controllerEvents: events => behavior.evaluate(events, false),
    shadowsEnabled() { return shadows.enabled; },
    instanceCount() {
      let count = 0;
      for (const { mesh } of managed.values()) if (mesh.isInstancedMesh) count += mesh.count;
      return count;
    },
    particleStats(id) {
      const entry = emitters.get(id);
      if (!entry) throw new OperationError('OBJECT_NOT_FOUND', 'No particle emitter has that ID in the viewer.');
      return { id, ...entry.particles.stats() };
    },
    parentFrameSnapshot: () => ({
      animationTime,
      pressableOffsets: pressables.offsets(),
      groupHeadings: [...headings].map(([id, heading]) => ({ id, angle: heading.angle ?? 0 })),
    }),
    setClockOffset: offset => { clockOffset = offset; },
  });
}
