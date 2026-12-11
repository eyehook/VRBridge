import { readFile } from 'node:fs/promises';
import { statusFor } from './transport.js';

function poseFailure(result) {
  const reason = ({
    DISCONNECTED: 'disconnected', INTERRUPTED: 'interrupted', TIMEOUT: 'timeout', BUSY: 'busy',
    TRACKING_UNAVAILABLE: 'pose-unavailable',
  })[result.error.code] ?? 'pose-unavailable';
  return { status: statusFor(result, applicationStatuses), body: { pose: null, reason } };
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
  maxObjects: integer('VRBRIDGE_MAX_OBJECTS', 128, 1, 1024),
  maxDimension: integer('VRBRIDGE_MAX_DIMENSION', 10, 1, 1000),
  maxScale: integer('VRBRIDGE_MAX_SCALE', 20, 1, 1000),
});

export const applicationStatuses = new Map([
  ['OBJECT_NOT_FOUND', 404], ['OBJECT_LIMIT', 409], ['TRACKING_UNAVAILABLE', 503], ['MARK_UNAVAILABLE', 503], ['CAPTURE_NOT_FOUND', 404],
  ['ANIMATION_NOT_FOUND', 404], ['MESH_NOT_FOUND', 404], ['INSTANCE_NOT_FOUND', 404], ['INSTANCE_LIMIT', 409],
  ['TEXTURE_NOT_FOUND', 404], ['TEXTURE_NAME_EXISTS', 409], ['INVALID_TEXTURE', 400], ['TEXTURE_SOURCE_UNAVAILABLE', 400],
]);

async function readPage(fileUrl, version) {
  const page = await readFile(fileUrl, 'utf8');
  return page.replaceAll('{{VERSION}}', version);
}

export const applicationFiles = new Map([
  ['/', ['../client/index.html', 'text/html']],
  ...['client', 'transcript', 'operations', 'api-schema', 'scene', 'primitive', 'tracking', 'connection', 'protocol', 'locomotion', 'hand-markers', 'spatial-mark', 'screenshot', 'texture-cache', 'resource-cache', 'mesh-format', 'mesh-cache', 'instance-format', 'instance-renderer', 'animation', 'path-animation'].map(
    name => [`/${name}.js`, [`../client/${name}.js`, 'text/javascript']]),
  ...['RoundedBoxGeometry', 'TeapotGeometry'].map(name => [
    `/three-geometries/${name}.js`, [`../node_modules/three/examples/jsm/geometries/${name}.js`, 'text/javascript'],
  ]),
  ['/style.css', ['../client/style.css', 'text/css']],
  ...['three.module', 'three.core'].map(name => [
    `/${name}.js`, [`../node_modules/three/build/${name}.js`, 'text/javascript'],
  ]),
].map(([path, [file, type]]) => {
  const fileUrl = new URL(file, import.meta.url);
  return [path, { type, load: version => path === '/' ? readPage(fileUrl, version) : readFile(fileUrl) }];
}));
