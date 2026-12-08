import * as THREE from '/three.module.js';
import { createTranscriptPanel } from '/transcript.js';

const connection = document.querySelector('#connection');
const enterVR = document.querySelector('#enter-vr');
const xrStatus = document.querySelector('#xr-status');
const scene = new THREE.Scene();
scene.background = new THREE.Color('#30343a');

const desktopCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 30);
desktopCamera.position.y = 1.55;
const xrCamera = new THREE.PerspectiveCamera(55, 1, 0.05, 30);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.querySelector('main').append(renderer.domElement);

const square = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
);
square.position.set(0, 1.55, -2);
scene.add(square);

const transcript = createTranscriptPanel();
scene.add(transcript.mesh);

const statusLight = new THREE.Mesh(
  new THREE.CircleGeometry(0.018, 24),
  new THREE.MeshBasicMaterial({ color: '#ffbf52', toneMapped: false }),
);
statusLight.position.set(0.48, 1.0, -2);
scene.add(statusLight);

function resize() {
  desktopCamera.aspect = window.innerWidth / window.innerHeight;
  desktopCamera.updateProjectionMatrix();
  if (!renderer.xr.isPresenting) renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
renderer.xr.addEventListener('sessionend', resize);
resize();
renderer.setAnimationLoop(() => {
  renderer.render(scene, renderer.xr.isPresenting ? xrCamera : desktopCamera);
});

function setStatus(label, color) {
  connection.textContent = label;
  statusLight.material.color.set(color);
}

const liveUrl = new URL('/live', location.href);
liveUrl.protocol = 'ws:';
function connect() {
  const socket = new WebSocket(liveUrl);
  socket.addEventListener('message', (event) => {
    const command = JSON.parse(event.data);
    if (command.type === 'transcript') {
      transcript.update(command.messages);
      return;
    }
    if (command.type !== 'color' || socket.readyState !== WebSocket.OPEN) return;

    square.material.color.set(command.color);
    setStatus('Connected', '#62d991');
    socket.send(JSON.stringify({ type: 'ack', commandId: command.commandId, color: command.color }));
  });
  socket.addEventListener('close', () => {
    transcript.update([]);
    setStatus('Disconnected · retrying', '#ffbf52');
    setTimeout(connect, 1000);
  });
  socket.addEventListener('error', () => socket.close());
}
connect();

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
