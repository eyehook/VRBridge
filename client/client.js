import { particleStatsOperation } from './particle-schema.js';
import * as THREE from 'three';
import { createRegistry } from './operations.js';
import { createSceneRenderer } from './scene.js';
import { createParentTracking, createTracking } from './tracking.js';
import { connectApplication } from './connection.js';
import { createTranscriptPanel, placeTranscript, pollTranscript } from './transcript.js';
import { createLocomotion } from './locomotion.js';
import { createHandMarkers } from './hand-markers.js';
import { createControllerInput } from './controller-input.js';
import { createSpatialMark } from './spatial-mark.js';
import { registerScreenshot } from './screenshot.js';

const connection = document.querySelector('#connection');
const enterVR = document.querySelector('#enter-vr');
const xrStatus = document.querySelector('#xr-status');
const scene = new THREE.Scene();
scene.background = new THREE.Color('#bacbd8');
const transcriptScene = new THREE.Scene();
transcriptScene.background = new THREE.Color('#000000');
const controls = document.querySelector('.controls');
const rig = new THREE.Group();
scene.add(rig);
const move = createLocomotion(rig);
const updateHandMarkers = createHandMarkers(rig);
const registry = createRegistry();
const spatialMark = createSpatialMark(registry, scene, rig);

const desktopCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 30);
desktopCamera.position.y = 1.55;
const xrCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 50);
rig.add(xrCamera);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(0);
document.querySelector('main').append(renderer.domElement);

const ground = new THREE.Group();
const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120),
  new THREE.MeshBasicMaterial({ color: '#f4f1e8' }));
floor.rotation.x = -Math.PI / 2;
ground.add(floor);
const grid = new THREE.GridHelper(120, 120, '#b5b8b8', '#b5b8b8');
grid.position.y = 0.002;
ground.add(grid);
scene.add(ground);
scene.add(new THREE.HemisphereLight('#e6efff', '#8a7765', 2));
for (const [position, intensity] of [[[3, 5, 2], 3], [[-3, 4, -5], 1.5]]) {
  const light = new THREE.DirectionalLight('#ffffff', intensity);
  light.position.fromArray(position);
  scene.add(light);
}

const transcript = createTranscriptPanel();
const transcriptAnchor = new THREE.Group();
transcriptAnchor.add(transcript.mesh);
transcriptScene.add(transcriptAnchor);
let transcriptOpen = false;
let stopTranscriptPolling;
const version = document.querySelector('main').dataset.version;

function toggleTranscript() {
  transcriptOpen = !transcriptOpen;
  transcriptAnchor.visible = false;
  controls.hidden = transcriptOpen;
  if (transcriptOpen) {
    stopTranscriptPolling = pollTranscript(version, transcript.update);
  } else {
    stopTranscriptPolling();
    stopTranscriptPolling = undefined;
    transcript.update([]);
  }
}

window.addEventListener('keydown', event => {
  if (event.code === 'KeyB' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey) {
    toggleTranscript();
  }
});

function resize() {
  desktopCamera.aspect = window.innerWidth / window.innerHeight;
  desktopCamera.updateProjectionMatrix();
  if (!renderer.xr.isPresenting) renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
let lastFrame;
const controllerInput = createControllerInput(registry, () => {
  if (transcriptOpen) toggleTranscript();
  spatialMark.cancel();
}, events => renderScene.controllerEvents(events));
renderer.xr.addEventListener('sessionstart', () => {
  controllerInput.reset();
  transcriptAnchor.visible = false;
});
renderer.xr.addEventListener('sessionend', () => {
  if (transcriptOpen) toggleTranscript();
  controllerInput.reset();
  updateHandMarkers();
  lastFrame = undefined;
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  rig.updateMatrixWorld(true);
  ground.position.set(0, 0, 0);
  resize();
});
resize();

function updateXR(frame, reference, head, dt, { left, right }) {
  const x = left?.axes[2] ?? 0;
  const y = left?.axes[3] ?? 0;
  const turn = right?.gamepad.axes[2] ?? 0;
  if (!transcriptOpen) updateHandMarkers(frame, reference);
  if (transcriptOpen ? transcriptAnchor.visible : !x && !y && !turn) return;
  if (!head) return;

  if (transcriptOpen) {
    placeTranscript(transcriptAnchor, head, rig);
    transcript.mesh.scale.setScalar(1);
    transcriptAnchor.visible = true;
  } else {
    move(head, x, y, turn, dt);
    ground.position.set(Math.round(rig.position.x), 0, Math.round(rig.position.z));
  }
}

const parentTracking = createParentTracking(registry, rig, desktopCamera, () => renderScene.parentFrameSnapshot());
const renderScene = createSceneRenderer(scene, parentTracking.frames);
renderScene.registerBehaviors(registry);
registry.registerDefinition(particleStatsOperation, ({ id }) => renderScene.particleStats(id));
let trackedReference;
renderer.xr.addEventListener('sessionstart', () => renderScene.interruptParticles());
renderer.xr.addEventListener('sessionend', () => {
  trackedReference?.removeEventListener('reset', renderScene.interruptParticles);
  trackedReference = undefined;
  renderScene.interruptParticles();
});
renderer.setAnimationLoop((time, frame) => {
  let controllerEvents;
  if (frame) {
    const dt = Math.min((time - (lastFrame ?? time)) / 1000, 0.05);
    lastFrame = time;
    const reference = renderer.xr.getReferenceSpace();
    if (trackedReference !== reference) {
      trackedReference?.removeEventListener('reset', renderScene.interruptParticles);
      trackedReference = reference;
      trackedReference?.addEventListener('reset', renderScene.interruptParticles);
      renderScene.interruptParticles();
    }
    const viewer = reference && frame.getViewerPose(reference);
    const input = controllerInput.sample(frame.session.inputSources);
    controllerEvents = input.events;
    if (input.admin?.transcript) toggleTranscript();
    updateXR(frame, reference, viewer?.transform, dt, input);
    parentTracking.update(frame, reference, viewer);
    if (input.admin) spatialMark.update(frame, reference, input.right, input.admin, transcriptOpen);
  } else if (transcriptOpen) {
    if (!transcriptAnchor.visible) {
      transcriptAnchor.position.copy(desktopCamera.position);
      transcriptAnchor.quaternion.identity();
      transcriptAnchor.visible = true;
    }
    transcript.mesh.scale.setScalar(Math.min(1, desktopCamera.aspect / 0.95));
  }
  if (!frame) parentTracking.update();
  renderScene.tick(undefined, controllerEvents);
  renderer.render(transcriptOpen ? transcriptScene : scene, frame ? xrCamera : desktopCamera);
});

createTracking(registry, renderer.xr, rig);
registerScreenshot(registry, { renderer, rig, desktopCamera, getScene: () => transcriptOpen ? transcriptScene : scene });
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
