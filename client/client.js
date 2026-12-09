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
function sampleViewerPose(callback) {
  const session = renderer.xr.getSession();
  const referenceSpace = renderer.xr.getReferenceSpace();
  if (!renderer.xr.isPresenting || !session || !referenceSpace) {
    callback(null);
    return;
  }

  session.requestAnimationFrame((_, frame) => {
    callback(frame.getViewerPose(referenceSpace));
  });
}

function samplePose(socket, requestId) {
  sampleViewerPose(pose => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const transform = pose && {
      position: { x: pose.transform.position.x, y: pose.transform.position.y, z: pose.transform.position.z },
      orientation: {
        x: pose.transform.orientation.x,
        y: pose.transform.orientation.y,
        z: pose.transform.orientation.z,
        w: pose.transform.orientation.w,
      },
      emulatedPosition: pose.emulatedPosition,
    };
    socket.send(JSON.stringify({ type: 'pose', requestId, pose: transform }));
  });
}

let captureRenderer;
const captureCamera = new THREE.PerspectiveCamera();

function captureScreenshot(socket, requestId) {
  function send(png) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (png) {
      socket.send(new Blob([requestId, png]));
    } else {
      socket.send(JSON.stringify({ type: 'screenshot', requestId }));
    }
  }

  sampleViewerPose(pose => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const view = pose?.views.find(candidate => candidate.eye === 'left') ?? pose?.views[0];
    if (!view) {
      send(null);
      return;
    }

    try {
      captureRenderer ??= new THREE.WebGLRenderer({ antialias: true });
      captureCamera.matrix.fromArray(view.transform.matrix);
      captureCamera.matrix.decompose(captureCamera.position, captureCamera.quaternion, captureCamera.scale);
      captureCamera.projectionMatrix.fromArray(view.projectionMatrix);
      captureCamera.projectionMatrixInverse.copy(captureCamera.projectionMatrix).invert();
      // Derive the output aspect ratio from the eye's projection.
      const aspect = view.projectionMatrix[5] / view.projectionMatrix[0];
      const width = Math.max(1, Math.round(1024 * Math.min(1, aspect)));
      const height = Math.max(1, Math.round(1024 * Math.min(1, 1 / aspect)));
      captureRenderer.setSize(width, height, false);
      captureRenderer.render(scene, captureCamera);
      captureRenderer.domElement.toBlob(send, 'image/png');
    } catch (error) {
      console.warn('VR screenshot capture failed:', error);
      send(null);
    }
  });
}

function connect() {
  const socket = new WebSocket(liveUrl);
  socket.addEventListener('message', (event) => {
    const command = JSON.parse(event.data);
    if (command.type === 'transcript') {
      transcript.update(command.messages);
      return;
    }
    if (command.type === 'get-pose') {
      samplePose(socket, command.requestId);
      return;
    }
    if (command.type === 'get-screenshot') {
      captureScreenshot(socket, command.requestId);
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
