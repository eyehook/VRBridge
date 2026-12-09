import * as THREE from 'three';
import { createRegistry, object, OperationError } from './operations.js';
import { registerScene } from './scene.js';
import { createTracking, sampleFrame } from './tracking.js';
import { connectApplication } from './connection.js';
import { createTranscriptPanel, placeTranscript } from './transcript.js';
import { createLocomotion } from './locomotion.js';
import { createHandMarkers } from './hand-markers.js';
import { createSpatialMark } from './spatial-mark.js';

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

function toggleTranscript() {
  transcriptOpen = !transcriptOpen;
  transcriptAnchor.visible = false;
  controls.hidden = transcriptOpen;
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
let bPressed = false;
renderer.xr.addEventListener('sessionstart', () => { transcriptAnchor.visible = false; });
renderer.xr.addEventListener('sessionend', () => {
  if (transcriptOpen) toggleTranscript();
  bPressed = false;
  updateHandMarkers();
  spatialMark.endSession();
  lastFrame = undefined;
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  rig.updateMatrixWorld(true);
  ground.position.set(0, 0, 0);
  resize();
});
resize();

function updateXR(frame, reference, dt) {
  let left;
  let right;
  for (const input of frame.session.inputSources) {
    if (input.gamepad?.mapping !== 'xr-standard') continue;
    if (input.handedness === 'left') left = input.gamepad;
    if (input.handedness === 'right') right = input;
  }
  const pressed = right?.gamepad.buttons[5]?.pressed === true;
  if (pressed && !bPressed) toggleTranscript();
  bPressed = pressed;
  const x = left?.axes[2] ?? 0;
  const y = left?.axes[3] ?? 0;
  const turn = right?.gamepad.axes[2] ?? 0;
  if (!transcriptOpen) updateHandMarkers(frame, reference);
  if (transcriptOpen ? transcriptAnchor.visible : !x && !y && !turn) return right;
  const head = reference && frame.getViewerPose(reference)?.transform;
  if (!head) return right;

  if (transcriptOpen) {
    placeTranscript(transcriptAnchor, head, rig);
    transcript.mesh.scale.setScalar(1);
    transcriptAnchor.visible = true;
  } else {
    move(head, x, y, turn, dt);
    ground.position.set(Math.round(rig.position.x), 0, Math.round(rig.position.z));
  }
  return right;
}

renderer.setAnimationLoop((time, frame) => {
  if (frame) {
    const dt = Math.min((time - (lastFrame ?? time)) / 1000, 0.05);
    lastFrame = time;
    const reference = renderer.xr.getReferenceSpace();
    const right = updateXR(frame, reference, dt);
    spatialMark.update(frame, reference, right, transcriptOpen);
  } else if (transcriptOpen) {
    if (!transcriptAnchor.visible) {
      transcriptAnchor.position.copy(desktopCamera.position);
      transcriptAnchor.quaternion.identity();
      transcriptAnchor.visible = true;
    }
    transcript.mesh.scale.setScalar(Math.min(1, desktopCamera.aspect / 0.95));
  }
  renderer.render(transcriptOpen ? transcriptScene : scene, frame ? xrCamera : desktopCamera);
});

let captureRenderer;
const captureCamera = new THREE.PerspectiveCamera();

async function captureScreenshot(_, signal) {
  const capture = await sampleFrame(renderer.xr, signal, sample => {
    const views = sample?.viewer?.views;
    const view = views?.find(candidate => candidate.eye === 'left') ?? views?.[0];
    if (!view) return null;
    const worldMatrix = new THREE.Matrix4().fromArray(view.transform.matrix).premultiply(rig.matrixWorld);
    return { worldMatrix, projection: view.projectionMatrix, scene: transcriptOpen ? transcriptScene : scene };
  });
  if (!capture) throw new OperationError('TRACKING_UNAVAILABLE', 'An immersive eye view is unavailable.');
  signal.throwIfAborted();

  captureRenderer ??= new THREE.WebGLRenderer({ antialias: true });
  captureCamera.matrix.copy(capture.worldMatrix);
  captureCamera.matrix.decompose(captureCamera.position, captureCamera.quaternion, captureCamera.scale);
  captureCamera.projectionMatrix.fromArray(capture.projection);
  captureCamera.projectionMatrixInverse.copy(captureCamera.projectionMatrix).invert();
  const aspect = capture.projection[5] / capture.projection[0];
  captureRenderer.setSize(
    Math.max(1, Math.round(1024 * Math.min(1, aspect))),
    Math.max(1, Math.round(1024 * Math.min(1, 1 / aspect))), false,
  );
  captureRenderer.render(capture.scene, captureCamera);
  const blob = await new Promise(resolve => captureRenderer.domElement.toBlob(resolve, 'image/png'));
  if (!blob) throw new OperationError('EXECUTION_FAILED', 'The browser could not encode the capture.');
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { png: data.slice(data.indexOf(',') + 1) };
}

const tracking = createTracking(registry, renderer.xr, rig);
registry.register('diagnostics.capture', 'Capture the immersive left-eye app view as base64 PNG.',
  object(), object({ png: { type: 'string' } }, ['png']), captureScreenshot);

connectApplication({
  registry,
  configure: limits => registerScene(registry, scene, tracking, limits, spatialMark.readPosition),
  onStatus(connected) {
    connection.textContent = connected ? 'Connected' : 'Disconnected · retrying';
    if (!connected) transcript.update([]);
  },
  onEvent(message) {
    if (message.type === 'transcript') transcript.update(message.messages);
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
