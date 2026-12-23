import { readFile } from 'node:fs/promises';
import { statusFor } from './transport.js';

function poseFailure(result) {
  const reason = ({
    DISCONNECTED: 'disconnected', INTERRUPTED: 'interrupted', TIMEOUT: 'timeout', BUSY: 'busy',
    TRACKING_UNAVAILABLE: 'pose-unavailable',
  })[result.error.code] ?? 'pose-unavailable';
  return { status: statusFor(result), body: { pose: null, reason } };
}

export const diagnostics = new Map([
  ['/pose', { method: 'GET', operation: 'player.getPose', async respond(result) {
    if (!result.success) return poseFailure(result);
    const headset = result.result?.headset;
    if (!headset?.available) return { status: 503, body: { pose: null, reason: 'pose-unavailable' } };
    const [x, y, z] = headset.position;
    const [qx, qy, qz, w] = headset.orientation;
    return { status: 200, body: { pose: {
      referenceSpace: 'local-floor', position: { x, y, z }, orientation: { x: qx, y: qy, z: qz, w },
      emulatedPosition: headset.emulatedPosition,
    } } };
  } }],
]);

export const applicationLimits = integer => ({
  maxInstances: integer('VRBRIDGE_MAX_INSTANCES', 100000, 1, 1000000),
  maxObjects: integer('VRBRIDGE_MAX_OBJECTS', 1024, 1, 1024),
  maxDimension: integer('VRBRIDGE_MAX_DIMENSION', 10, 1, 1000),
  maxScale: integer('VRBRIDGE_MAX_SCALE', 20, 1, 1000),
});

const threePackage = new URL('../node_modules/three/package.json', import.meta.url);
const { version: threeVersion } = JSON.parse(await readFile(threePackage, 'utf8'));
const threePath = `/vendor/three/${threeVersion}`;
const vendorCache = 'public, max-age=31536000, immutable';

async function readPage(fileUrl, version) {
  const page = await readFile(fileUrl, 'utf8');
  return page.replaceAll('{{VERSION}}', version).replaceAll('{{THREE_PATH}}', threePath);
}

export const applicationFiles = new Map([
  ['/', ['../client/index.html', 'text/html']],
  ['/vendor/rapier3d-compat-0.21.0/rapier.mjs', ['../vendor/rapier3d-compat-0.21.0/rapier.mjs', 'text/javascript', vendorCache]],
  ...['core','wasm'].map(name => [`/vendor/recast-0.44.0/${name}.mjs`,
    [`../vendor/recast-0.44.0/${name}.mjs`, 'text/javascript', vendorCache]]),
  ...['capabilities', 'nav-schema', 'nav-surface', 'nav-runtime', 'physics', 'admin-settings', 'frame-profiler', 'settings', 'ground', 'view', 'sky', 'terrain', 'terrain-schema', 'heightfield', 'controller-input', 'behavior-schema', 'behavior-links', 'spawning', 'conditions', 'random-expression', 'position', 'position-schema', 'spatial-query', 'hit-routing', 'sound', 'scene-state', 'behavior', 'timers', 'control', 'motion', 'detection', 'pressable', 'player-motion', 'client', 'transcript', 'operations', 'api-schema', 'lighting-schema', 'shadow-format', 'shadow-preview', 'shadows', 'scene', 'primitive', 'tracking', 'connection', 'protocol', 'locomotion', 'surfaces', 'hand-markers', 'spatial-mark', 'screenshot', 'texture-cache', 'resource-cache', 'mesh-format', 'mesh-cache', 'instance-format', 'instance-renderer', 'animation', 'animation-player', 'model', 'model-control', 'model-control-schema', 'animation-assets', 'path-animation', 'parenting', 'particle-schema', 'particle-renderer'].map(
    name => [`/${name}.js`, [`../client/${name}.js`, 'text/javascript']]),
  ['/style.css', ['../client/style.css', 'text/css']],
  ...['core', 'layout', 'xr'].map(name => [
    `/vendor/tactile/${name}.js`, [`../vendor/tactile/${name}.js`, 'text/javascript'],
  ]),
  ...['RoundedBoxGeometry', 'TeapotGeometry'].map(name => [
    `${threePath}/geometries/${name}.js`, [`../node_modules/three/examples/jsm/geometries/${name}.js`, 'text/javascript', vendorCache],
  ]),
  ...['loaders/GLTFLoader', 'utils/BufferGeometryUtils', 'utils/SkeletonUtils'].map(name => [
    `${threePath}/${name}.js`, [`../node_modules/three/examples/jsm/${name}.js`, 'text/javascript', vendorCache],
  ]),
  ...['three.module', 'three.core'].map(name => [
    `${threePath}/${name}.js`, [`../node_modules/three/build/${name}.js`, 'text/javascript', vendorCache],
  ]),
].map(([path, [file, type, cacheControl = 'no-store']]) => {
  const fileUrl = new URL(file, import.meta.url);
  return [path, { type, cacheControl, load: version => path === '/' ? readPage(fileUrl, version) : readFile(fileUrl) }];
}));
