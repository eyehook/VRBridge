import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { statusFor } from './transport.js';

const screenshotsDirectory = new URL('../screenshots/', import.meta.url);
const screenshotPath = new URL('latest.png', screenshotsDirectory);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

function legacyFailure(result, field) {
  const reason = ({
    DISCONNECTED: 'disconnected', INTERRUPTED: 'interrupted', TIMEOUT: 'timeout', BUSY: 'busy',
    TRACKING_UNAVAILABLE: field + '-unavailable',
  })[result.error.code] ?? field + '-unavailable';
  return { status: statusFor(result, applicationStatuses), body: { [field]: null, reason } };
}

export const diagnostics = new Map([
  ['/pose', { method: 'GET', operation: 'player.getPose', async respond(result) {
    if (!result.success) return legacyFailure(result, 'pose');
    const headset = result.result?.headset;
    if (!headset?.available) return { status: 503, body: { pose: null, reason: 'pose-unavailable' } };
    const [x, y, z] = headset.position;
    const [qx, qy, qz, w] = headset.orientation;
    return { status: 200, body: { pose: {
      referenceSpace: 'local-floor', position: { x, y, z }, orientation: { x: qx, y: qy, z: qz, w },
      emulatedPosition: headset.emulatedPosition,
    } } };
  } }],
  ['/screenshot', { method: 'POST', operation: 'diagnostics.capture', async respond(result) {
    if (!result.success) return legacyFailure(result, 'screenshot');
    const encoded = result.result?.png;
    const png = typeof encoded === 'string' ? Buffer.from(encoded, 'base64') : Buffer.alloc(0);
    if (png.length < 33 || png.length > 5 * 1024 * 1024 || !png.subarray(0, 8).equals(pngSignature) ||
        png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) < 1 || png.readUInt32BE(16) > 1024 ||
        png.readUInt32BE(20) < 1 || png.readUInt32BE(20) > 1024) {
      return { status: 503, body: { screenshot: null, reason: 'screenshot-unavailable' } };
    }

    const temporary = new URL(randomUUID() + '.tmp', screenshotsDirectory);
    try {
      await mkdir(screenshotsDirectory, { recursive: true });
      await writeFile(temporary, png, { flag: 'wx' });
      await rename(temporary, screenshotPath);
    } catch (error) {
      console.error('Could not save VR screenshot:', error.code ?? error.name);
      return { status: 500, body: { screenshot: null, reason: 'save-failed' } };
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return { status: 200, body: { screenshot: fileURLToPath(screenshotPath) } };
  } }],
]);

export const applicationLimits = integer => ({
  maxObjects: integer('VRBRIDGE_MAX_OBJECTS', 128, 1, 1024),
  maxDimension: integer('VRBRIDGE_MAX_DIMENSION', 10, 1, 1000),
  maxScale: integer('VRBRIDGE_MAX_SCALE', 20, 1, 1000),
});

export const applicationStatuses = new Map([
  ['OBJECT_NOT_FOUND', 404], ['OBJECT_LIMIT', 409], ['TRACKING_UNAVAILABLE', 503],
]);

async function readPage(fileUrl) {
  const [page, versionFile] = await Promise.all([
    readFile(fileUrl, 'utf8'),
    readFile(new URL('../VERSION', import.meta.url), 'utf8'),
  ]);
  const version = versionFile.trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION must use major.minor.patch format.');
  return page.replace('{{VERSION}}', version);
}

export const applicationFiles = new Map([
  ['/', ['../client/index.html', 'text/html']],
  ...['client', 'transcript', 'operations', 'scene', 'tracking', 'connection', 'protocol', 'locomotion', 'hand-markers', 'spatial-mark'].map(
    name => [`/${name}.js`, [`../client/${name}.js`, 'text/javascript']]),
  ['/style.css', ['../client/style.css', 'text/css']],
  ...['three.module', 'three.core'].map(name => [
    `/${name}.js`, [`../node_modules/three/build/${name}.js`, 'text/javascript'],
  ]),
].map(([path, [file, type]]) => {
  const fileUrl = new URL(file, import.meta.url);
  return [path, { type, load: () => path === '/' ? readPage(fileUrl) : readFile(fileUrl) }];
}));
