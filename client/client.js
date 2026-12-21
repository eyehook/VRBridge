import { installShadows } from './shadows.js';
import { createView } from './view.js';
import { behaviorLiveOperations } from './behavior-schema.js';
import { defaultLocomotion, viewerStatus } from './api-schema.js';
import { createSurfaces, smoothElevation } from './surfaces.js';
import { createTerrain } from './terrain.js';
import { particleStatsOperation } from './particle-schema.js';
import * as THREE from 'three';
import { createRegistry } from './operations.js';
import { createSceneRenderer } from './scene.js';
import { createGround } from './ground.js';
import { createSky } from './sky.js';
import { createTextureCache } from './texture-cache.js';
import { createParentTracking, createTracking } from './tracking.js';
import { connectApplication } from './connection.js';
import { pollTranscript } from './transcript.js';
import { createAdminSettings } from './admin-settings.js';
import { applyHeightOffset, readSettings, saveSettings } from './settings.js';
import { createLocomotion, hasWalkingInput } from './locomotion.js';
import { createPlayerMotion } from './player-motion.js';
import { createHandMarkers } from './hand-markers.js';
import { createControllerInput } from './controller-input.js';
import { createSpatialMark } from './spatial-mark.js';
import { registerScreenshot } from './screenshot.js';
import { createFrameProfiler, profileOperation } from './frame-profiler.js';

const connection = document.querySelector('#connection');
const enterVR = document.querySelector('#enter-vr');
const xrStatus = document.querySelector('#xr-status');
const scene = new THREE.Scene();
const controls = document.querySelector('.controls');
const rig = new THREE.Group();
scene.add(rig);
const move = createLocomotion(rig);
let locomotion = defaultLocomotion;
const updateHandMarkers = createHandMarkers(rig);
const registry = createRegistry();

const desktopCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 30);
desktopCamera.position.y = 1.55;
const xrCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 50);
rig.add(xrCamera);
const view = createView(scene, desktopCamera, xrCamera);
const renderer = new THREE.WebGLRenderer({ antialias: true });
const shadowStats = installShadows(renderer);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(0);
document.querySelector('main').append(renderer.domElement);

const textures = createTextureCache();
const setSky = createSky(scene, textures);
const ground = createGround(scene, textures);
const headOffset = new THREE.Vector3();
let pendingSpawn;
let pendingWorldSpawn;
let authoredSpawnSession = false;
let groundY = 0;
let supportY = 0;
let onGround = true;

const terrain = createTerrain(scene, () => {
  const bounds = terrain.bounds;
  surfaces.reset();
  if (!authoredSpawnSession) {
    playerMotion.reset();
    onGround = true;
    supportY = 0;
    pendingSpawn = terrain.spawn;
  }
  ground.setTerrainActive(Boolean(bounds));
  ground.recenter(bounds ? 0 : rig.position.x, bounds ? 0 : rig.position.z);
  terrain.setMaterial(ground.material);
  view.setBounds(bounds);
  const [x, z] = terrain.spawn ?? [0, 0];
  desktopCamera.quaternion.identity();
  desktopCamera.position.set(x, (terrain.height(x, z) ?? 0) + 1.55, z);
  if (!renderer.xr.isPresenting) {
    rig.position.set(0, 0, 0);
    rig.updateMatrixWorld(true);
  }
  if (!bounds && !authoredSpawnSession) {
    groundY = 0;
    if (renderer.xr.isPresenting) applyHeightOffset(rig, settings.heightOffset);
  }
  spatialMark.cancel();
  renderScene.interruptParticles();
});
const surfaces = createSurfaces(terrain);
const spatialMark = createSpatialMark(registry, scene, rig, terrain);

const settings = readSettings();
const profiler = createFrameProfiler();
registry.registerDefinition(profileOperation, () => profiler.snapshot());
const adminSettings = createAdminSettings({
  settings, profiler,
  commitSettings(draft) {
    Object.assign(settings, draft);
    if (renderer.xr.isPresenting) applyHeightOffset(rig, settings.heightOffset, groundY);
    saveSettings(settings);
  },
});
const version = document.querySelector('main').dataset.version;
let stopTranscriptPolling = pollTranscript(version, adminSettings.updateTranscript);
window.addEventListener('pagehide', () => {
  setSettingsOpen(false, { discard: true });
  stopTranscriptPolling();
  stopTranscriptPolling = undefined;
});
window.addEventListener('pageshow', () => {
  stopTranscriptPolling ??= pollTranscript(version, adminSettings.updateTranscript);
});

function setSettingsOpen(open, options) {
  profiler.setPaused(open);
  adminSettings.setOpen(open, options);
  controls.hidden = open;
}

window.addEventListener('keydown', event => {
  if (!renderer.xr.isPresenting && event.code === 'KeyB' &&
      !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey) {
    setSettingsOpen(!adminSettings.open, { desktop: true });
  }
});

const canvas = renderer.domElement;
const desktopRay = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let desktopPointerId;
function aimDesktop(event, pressed) {
  const bounds = canvas.getBoundingClientRect();
  pointer.set(
    (event.clientX - bounds.left) / bounds.width * 2 - 1,
    1 - (event.clientY - bounds.top) / bounds.height * 2,
  );
  desktopCamera.updateMatrixWorld();
  desktopRay.setFromCamera(pointer, desktopCamera);
  adminSettings.desktopPointer(desktopRay.ray, pressed);
}
function desktopSettingsOpen() {
  return adminSettings.open && !renderer.xr.isPresenting;
}
canvas.addEventListener('pointerdown', event => {
  if (!desktopSettingsOpen() || desktopPointerId !== undefined || event.button !== 0) return;
  desktopPointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  aimDesktop(event, true);
});
canvas.addEventListener('pointermove', event => {
  if (!desktopSettingsOpen() || (desktopPointerId !== undefined && event.pointerId !== desktopPointerId)) return;
  aimDesktop(event, desktopPointerId !== undefined);
});
canvas.addEventListener('pointerup', event => {
  if (event.pointerId !== desktopPointerId) return;
  desktopPointerId = undefined;
  if (desktopSettingsOpen()) aimDesktop(event, false);
});
canvas.addEventListener('lostpointercapture', event => {
  if (event.pointerId !== desktopPointerId) return;
  desktopPointerId = undefined;
  adminSettings.cancelPointer();
});
canvas.addEventListener('pointerleave', () => {
  if (desktopSettingsOpen() && desktopPointerId === undefined) adminSettings.cancelPointer();
});

function resize() {
  desktopCamera.aspect = window.innerWidth / window.innerHeight;
  desktopCamera.updateProjectionMatrix();
  if (!renderer.xr.isPresenting) renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
let lastFrame;
document.addEventListener('visibilitychange', () => { lastFrame = undefined; });
const controllerInput = createControllerInput(registry, () => {
  setSettingsOpen(false);
  spatialMark.cancel();
}, events => renderScene.controllerEvents(events));
renderer.xr.addEventListener('sessionstart', () => {
  setSettingsOpen(false, { discard: true });
  controllerInput.reset();
  playerMotion.reset();
  surfaces.reset();
  onGround = true;
  supportY = 0;
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  pendingWorldSpawn = locomotion.spawn;
  authoredSpawnSession = Boolean(pendingWorldSpawn);
  pendingSpawn = authoredSpawnSession ? undefined : terrain.spawn;
  groundY = 0;
  applyHeightOffset(rig, settings.heightOffset);
});
renderer.xr.addEventListener('sessionend', () => {
  pendingWorldSpawn = undefined;
  authoredSpawnSession = false;
  parentTracking.invalidate();
  setSettingsOpen(false, { discard: true });
  controllerInput.reset();
  playerMotion.reset();
  surfaces.reset();
  onGround = true;
  supportY = 0;
  updateHandMarkers();
  lastFrame = undefined;
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  rig.updateMatrixWorld(true);
  groundY = 0;
  ground.recenter(0, 0);
  resize();
});
resize();

function updateTerrainPosition() {
  const { minX, minZ, maxX, maxZ } = terrain.bounds;
  const x = THREE.MathUtils.clamp(pendingSpawn?.[0] ?? rig.position.x + headOffset.x, minX, maxX);
  const z = THREE.MathUtils.clamp(pendingSpawn?.[1] ?? rig.position.z + headOffset.z, minZ, maxZ);
  const spawning = !!pendingSpawn;
  pendingSpawn = undefined;
  rig.position.x = x - headOffset.x;
  rig.position.z = z - headOffset.z;
  supportY = terrain.height(x, z);
  if (spawning || !surfaces.size) groundY = supportY;
  applyHeightOffset(rig, settings.heightOffset, groundY);
}

function updateXR(frame, reference, head, dt, { thumbsticks: { left, right } }, allowMovement, wasRiding) {
  if (allowMovement) updateHandMarkers(frame, reference);
  if (!head || wasRiding) return;
  const x = locomotion.walking.enabled ? left.x ?? 0 : 0;
  const y = locomotion.walking.enabled ? left.y ?? 0 : 0;
  const turn = locomotion.turning.enabled ? right.x ?? 0 : 0;
  headOffset.copy(head.position).applyQuaternion(rig.quaternion);
  if (pendingWorldSpawn) {
    const [spawnX, spawnY, spawnZ] = pendingWorldSpawn;
    pendingWorldSpawn = undefined;
    rig.position.x = spawnX - headOffset.x;
    rig.position.z = spawnZ - headOffset.z;
    supportY = groundY = spawnY;
    onGround = spawnY === (terrain.active ? terrain.height(spawnX, spawnZ) : 0);
    applyHeightOffset(rig, settings.heightOffset, groundY);
    if (!terrain.active) ground.recenter(spawnX, spawnZ);
    return;
  }
  const walking = allowMovement && hasWalkingInput(x, y);
  if (playerMotion.placed && walking) {
    const base = terrain.height(rig.position.x + headOffset.x, rig.position.z + headOffset.z);
    if (surfaces.size || base !== null) {
      playerMotion.reset();
      onGround = !surfaces.size;
    }
  }
  if (terrain.active && onGround && !playerMotion.placed) updateTerrainPosition();
  const previousX = rig.position.x + headOffset.x;
  const previousZ = rig.position.z + headOffset.z;
  if (allowMovement && (x || y || turn)) move(head, x, y, turn, dt, locomotion);
  if (walking && !playerMotion.placed && (terrain.active || surfaces.size || !onGround)) {
    headOffset.copy(head.position).applyQuaternion(rig.quaternion);
    const next = surfaces.walk(previousX, supportY, previousZ,
      rig.position.x + headOffset.x - previousX, rig.position.z + headOffset.z - previousZ,
      Math.max(0.1, head.position.y + settings.heightOffset), groundY);
    rig.position.x = next.x - headOffset.x;
    rig.position.z = next.z - headOffset.z;
    supportY = next.y;
    onGround = supportY === (terrain.active ? terrain.height(next.x, next.z) : 0);
    if (!surfaces.size && onGround) groundY = supportY;
    applyHeightOffset(rig, settings.heightOffset, groundY);
  }
  if (groundY !== supportY && !playerMotion.placed) {
    groundY = smoothElevation(groundY, supportY, dt);
    applyHeightOffset(rig, settings.heightOffset, groundY);
  }
  if (walking && !terrain.active) ground.recenter(rig.position.x, rig.position.z);
}

const playerDelta = new THREE.Vector3();
const playerMotion = createPlayerMotion((position, jump, controlled, rotation) => {
  const immersive = renderer.xr.isPresenting;
  if (jump) surfaces.reset();
  if (jump || controlled) playerDelta.subVectors(position, rig.position);
  if (rotation) rig.quaternion.copy(rotation);
  rig.position.copy(position);
  rig.updateMatrixWorld(true);
  pendingSpawn = pendingWorldSpawn = undefined;
  supportY = groundY = position.y - settings.heightOffset;
  if (!immersive) {
    desktopCamera.quaternion.copy(rig.quaternion);
    desktopCamera.position.set(0, 1.55, 0).applyQuaternion(rig.quaternion).add(position);
    desktopCamera.updateMatrixWorld(true);
  }
  const x = position.x + (immersive ? headOffset.x : 0);
  const z = position.z + (immersive ? headOffset.z : 0);
  if (!terrain.active) ground.recenter(x, z);
  if (rotation) parentTracking.rebase(immersive);
  else if (jump || controlled) parentTracking.translate(playerDelta, immersive);
  if (jump) {
    if (terrain.active) terrain.update(x, z);
    playerJumped = true;
    spatialMark.cancel();
    renderScene.interruptParticles();
  }
});
const parentTracking = createParentTracking(registry, rig, desktopCamera, () => renderScene.parentFrameSnapshot());
const renderScene = createSceneRenderer(scene, parentTracking.frames, {
  readMark: spatialMark.readPosition,
  ground, terrain, surfaces, textures, setSky, playerMotion,
  setView(settings) {
    view.setView(settings);
    ground.setViewDistance(settings.viewDistance);
  },
  setLocomotion(settings = defaultLocomotion) { locomotion = settings; },
});
renderScene.registerBehaviors(registry);
for (const event of ['click', 'keydown', 'pointerdown']) {
  window.addEventListener(event, renderScene.activateAudio, { capture: true });
}
renderScene.registerDiagnostics(registry);
registry.registerDefinition(particleStatsOperation, ({ id }) => renderScene.particleStats(id));
let trackedReference;
let trackingInterrupted = false;
let trackingAvailable = null;
let playerJumped = false;
let adminEntries = controllerInput.adminEntries;
function interruptTrackedMotion() {
  trackingInterrupted = true;
  trackingAvailable = null;
  renderScene.interruptParticles();
}
renderer.xr.addEventListener('sessionstart', interruptTrackedMotion);
renderer.xr.addEventListener('sessionend', () => {
  trackedReference?.removeEventListener('reset', interruptTrackedMotion);
  trackedReference = undefined;
  interruptTrackedMotion();
});
renderer.setAnimationLoop((time, frame) => {
  const started = performance.now();
  const elapsed = Math.max(0, (time - (lastFrame ?? time)) / 1000);
  const dt = Math.min(elapsed, 0.05);
  lastFrame = time;
  let controllerEvents, thumbsticks;
  let inAdmin = false;
  if (frame) {
    const reference = renderer.xr.getReferenceSpace();
    if (trackedReference !== reference) {
      trackedReference?.removeEventListener('reset', interruptTrackedMotion);
      trackedReference = reference;
      trackedReference?.addEventListener('reset', interruptTrackedMotion);
      interruptTrackedMotion();
    }
    const viewer = reference && frame.getViewerPose(reference);
    trackingAvailable = Boolean(viewer);
    const input = controllerInput.sample(frame.session.inputSources, source =>
      Boolean(viewer && !trackingInterrupted && source.targetRaySpace && frame.getPose(source.targetRaySpace, reference)));
    controllerEvents = input.events;
    thumbsticks = input.thumbsticks;
    inAdmin = Boolean(input.admin);
    const toggledSettings = input.admin?.settings;
    if (toggledSettings) setSettingsOpen(!adminSettings.open);
    const wasRiding = playerMotion.riding || playerMotion.controlled;
    if (!inAdmin && !adminSettings.open && viewer && !trackingInterrupted) playerMotion.advance(elapsed);
    updateXR(frame, reference, viewer?.transform, dt, input, !adminSettings.open && !toggledSettings, wasRiding);
    if (adminSettings.open) {
      const pose = reference && input.right?.targetRayMode === 'tracked-pointer'
        ? frame.getPose(input.right.targetRaySpace, reference) : null;
      adminSettings.updateXR(viewer?.transform, rig.matrixWorld, pose, input.admin.selectSettings, dt);
    } else if (!toggledSettings && input.admin) {
      spatialMark.update(frame, reference, input.right, input.admin);
    }
    if (terrain.active && viewer) {
      headOffset.copy(viewer.transform.position).applyQuaternion(rig.quaternion);
      terrain.update(rig.position.x + headOffset.x, rig.position.z + headOffset.z);
    }
    parentTracking.update(frame, reference, viewer);
  } else if (adminSettings.open) {
    adminSettings.updateDesktop(desktopCamera, dt);
  }
  if (!frame) {
    if (!renderer.xr.isPresenting && !adminSettings.open && !document.hidden) playerMotion.advance(elapsed);
    terrain.update(desktopCamera.position.x, desktopCamera.position.z);
    parentTracking.update();
  }
  const suspension = inAdmin || adminSettings.open || adminEntries !== controllerInput.adminEntries ? 'admin'
    : !frame || trackingInterrupted ? 'trackingLost' : playerJumped ? 'repositioned' : null;
  adminEntries = controllerInput.adminEntries;
  trackingInterrupted = false;
  playerJumped = false;
  const rideInterruption = suspension === 'admin' ? 'admin'
    : (frame ? suspension === 'trackingLost' || !trackingAvailable : renderer.xr.isPresenting || document.hidden)
      ? 'trackingLost' : null;
  renderScene.tick(undefined, controllerEvents, suspension, thumbsticks, rideInterruption);
  renderScene.shadowAdmin(controllerInput.admin);
  renderer.shadowMap.enabled = renderScene.shadowsEnabled();
  renderer.render(adminSettings.open ? adminSettings.scene : scene, frame ? xrCamera : desktopCamera);
  if (!adminSettings.open) {
    profiler.record(time, performance.now() - started, frame?.session ?? null,
      renderer.info.render, renderScene.instanceCount(), shadowStats);
  }
});

createTracking(registry, renderer.xr, rig);
registerScreenshot(registry, { renderer, rig, xrCamera, desktopCamera, getScene: () => adminSettings.open ? adminSettings.scene : scene });
registry.registerDefinition(behaviorLiveOperations.inspectLocomotion, () => {
  const head = renderer.xr.isPresenting && trackingAvailable && !trackingInterrupted && parentTracking.frames.get('headset');
  return surfaces.inspectPlayer(head, supportY, groundY, playerMotion.placed);
});
registry.registerDefinition(viewerStatus, () => ({
  viewerVersion: version, immersive: renderer.xr.isPresenting,
  trackingAvailable: renderer.xr.isPresenting ? trackingAvailable : null, ...renderScene.readiness(),
}));
connectApplication({
  version,
  registry,
  renderScene,
  onStatus(connected, message) {
    connection.textContent = message ?? (connected ? 'Connected' : 'Disconnected · retrying');
  },
});

async function configureXR() {
  if (!window.isSecureContext) {
    xrStatus.textContent = 'Open VRBridge at localhost to enter VR.';
    return;
  }
  if (!await navigator.xr?.isSessionSupported('immersive-vr')) {
    xrStatus.textContent = 'Immersive VR unavailable.';
    return;
  }
  enterVR.disabled = false;
  enterVR.addEventListener('click', async () => {
    enterVR.disabled = true;
    xrStatus.textContent = '';
    let session;
    try {
      session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
      session.addEventListener('selectstart', renderScene.activateAudio);
      session.addEventListener('end', () => { enterVR.disabled = false; });
      await renderer.xr.setSession(session);
    } catch (error) {
      if (session) await session.end().catch(() => {});
      enterVR.disabled = false;
      xrStatus.textContent = error.message;
    }
  });
}
configureXR().catch((error) => { xrStatus.textContent = error.message; });
