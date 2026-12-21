import { readShadow } from './shadows.js';
import { serveSound } from './sounds.js';
import { serveTerrain } from './terrain.js';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createTransport, isLocal, readBody, readRequest, sendJson, statusFor } from './transport.js';
import { transformBytes } from '../client/instance-format.js';
import { failure } from '../client/protocol.js';
import { applicationFiles, diagnostics, applicationLimits } from './application.js';
import { createTranscriptReader } from './transcript.js';
import { createScreenshots } from './screenshots.js';
import { modelBytes } from './models.js';
import { handleMesh } from './meshes.js';
import { serveTexture } from './textures.js';
import { createApi } from './api.js';
import { openScene } from './scene.js';

function integer(name, fallback, minimum, maximum) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

const port = integer('PORT', 8080, 0, 65535);
const maxRequestBytes = integer('VRBRIDGE_MAX_REQUEST_BYTES', 262144, 256, 1048576);
const timeoutMs = integer('VRBRIDGE_TIMEOUT_MS', 3000, 100, 30000);
const limits = applicationLimits(integer);
const version = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION must use major.minor.patch format.');

const { VRBRIDGE_TLS_CERT: cert, VRBRIDGE_TLS_KEY: key } = process.env;
if (Boolean(cert) !== Boolean(key)) throw new Error('Set both VRBRIDGE_TLS_CERT and VRBRIDGE_TLS_KEY for HTTPS.');
const listener = (request, response) => {
  handle(request, response).catch(error => {
    if (!response.headersSent && !response.destroyed) {
      console.error(error);
      sendJson(response, 500, failure(null, 'INTERNAL_ERROR', 'Unable to process the request.'));
    }
  });
};
const server = cert ? createHttpsServer({ cert: readFileSync(cert), key: readFileSync(key) }, listener)
  : createHttpServer(listener);
const readTranscript = createTranscriptReader(process.env.VRBRIDGE_TRANSCRIPT_FILE);
const transport = createTransport(server, {
  version, timeoutMs, maxResponseBytes: 8 * 1024 * 1024, sceneSnapshot: () => scene.snapshot(),
});
const scene = await openScene(limits, transport);
const screenshots = createScreenshots(transport);
const execute = createApi(scene, screenshots, transport.execute, { version, maxRequestBytes, connected: transport.connected });

async function handle(request, response) {
  const path = request.url.split('?')[0];
  if (!isLocal(request)) {
    sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use a loopback URL.'));
    return;
  }
  const instanceUpload = /^\/instances\/(object-[1-9]\d{0,15})\/transforms$/.exec(path);
  if (instanceUpload) {
    if (request.headers.origin || request.headers['sec-fetch-site']) {
      return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the local HTTP API from the Mac.'));
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Method not allowed.'));
    }
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream') {
      return sendJson(response, 415, failure(null, 'UNSUPPORTED_CONTENT_TYPE', 'Use application/octet-stream.'));
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const bytes = await readBody(request, response, limits.maxInstances * transformBytes);
    if (!bytes || response.destroyed) return;
    const result = await scene.addPacked(instanceUpload[1], bytes, controller.signal);
    if (!response.destroyed) sendJson(response, statusFor(result), result);
    return;
  }
  if (path.startsWith('/screenshot/')) {
    await screenshots.upload(request, response, path.slice('/screenshot/'.length));
    return;
  }
  if (path === '/mesh/uploads' || path.startsWith('/mesh/uploads/')) {
    await handleMesh(request, response, path === '/mesh/uploads' ? undefined : path.slice('/mesh/uploads/'.length));
    return;
  }
  const model = /^\/models\/([a-f0-9]{64})$/.exec(path);
  if (model) {
    if (request.method !== 'GET' || ![undefined,'same-origin'].includes(request.headers['sec-fetch-site']))
      return sendJson(response,403,failure(null,'FORBIDDEN','Use a same-origin GET.'));
    const bytes = await modelBytes(model[1]).catch(() => null);
    if (!bytes) return sendJson(response,404,failure(null,'OBJECT_NOT_FOUND','Model unavailable.'));
    response.writeHead(200, { 'Content-Type':'model/gltf-binary', 'Cache-Control':'no-store' });
    return response.end(bytes);
  }
  const shadow = /^\/shadows\/([a-f0-9]{64})$/.exec(path);
  if (shadow) {
    if (request.method !== 'GET' || ![undefined,'same-origin'].includes(request.headers['sec-fetch-site']))
      return sendJson(response,403,failure(null,'FORBIDDEN','Use a same-origin GET.'));
    const asset = await readShadow(shadow[1]).catch(()=>null);
    if (!asset) return sendJson(response,404,failure(null,'OBJECT_NOT_FOUND','Shadow unavailable.'));
    response.writeHead(200, { 'Content-Type':'application/octet-stream', 'Cache-Control':'no-store' });
    return response.end(asset.bytes);
  }
  const surface = /^\/surfaces\/([a-f0-9]{64})$/.exec(path);
  if (surface) {
    if (request.method !== 'GET' || ![undefined,'same-origin'].includes(request.headers['sec-fetch-site'])) {
      return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the same-origin viewer.'));
    }
    const bytes = await scene.navigationAsset(surface[1]).catch(()=>null);
    if (!bytes) return sendJson(response, 404, failure(null, 'OBJECT_NOT_FOUND', 'Surface unavailable.'));
    response.writeHead(200, { 'Content-Type':'application/octet-stream', 'Cache-Control':'no-store' });
    return response.end(bytes);
  }
  if (path.startsWith('/terrain/assets/')) {
    await serveTerrain(request, response, path.slice('/terrain/assets/'.length));
    return;
  }
  if (path.startsWith('/sounds/')) {
    await serveSound(request, response, path.slice('/sounds/'.length));
    return;
  }
  if (path.startsWith('/assets/')) {
    await serveTexture(request, response, path.slice('/assets/'.length));
    return;
  }
  if (path === '/session' || path === '/transcript') {
    if (request.method !== 'GET' || request.headers.origin ||
        request.headers['x-vrbridge-client'] !== '1' ||
        ![undefined, 'same-origin'].includes(request.headers['sec-fetch-site'])) {
      sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the same-origin application request.'));
      return;
    }
    const viewerVersion = request.headers['x-vrbridge-version'];
    if (viewerVersion !== version) {
      sendJson(response, 409, {
        ...failure(null, 'VERSION_MISMATCH', 'Reload the viewer to match the running bridge version.'),
        serverVersion: version, viewerVersion: viewerVersion ?? null,
      });
      return;
    }
    if (path === '/transcript') {
      const messages = await readTranscript();
      if (!response.destroyed) sendJson(response, 200, { messages });
      return;
    }
    sendJson(response, 200, { token: transport.token, limits, serverTime: performance.now() });
    return;
  }

  const diagnostic = diagnostics.get(path);
  const method = diagnostic?.method ?? { '/execute': 'POST', '/state': 'GET' }[path];
  if (method) {
    if (request.headers.origin || request.headers['sec-fetch-site']) {
      sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the local HTTP API from the Mac.'));
      return;
    }
    if (request.method !== method) {
      response.setHeader('Allow', method);
      sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Method not allowed.'));
      return;
    }
    if (path === '/state') {
      sendJson(response, 200, { connected: transport.connected() });
      return;
    }

    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const data = diagnostic ? { operation: diagnostic.operation } : await readRequest(request, response, maxRequestBytes);
    if (!data || response.destroyed) return;
    const result = await execute(data.operation, data.params ?? {}, controller.signal);
    if (response.destroyed) return;
    if (diagnostic) {
      const { status, body } = await diagnostic.respond(result);
      sendJson(response, status, body);
      return;
    }
    sendJson(response, statusFor(result), result);
    return;
  }

  const file = applicationFiles.get(path);
  if (request.method !== 'GET' || !file) {
    sendJson(response, 404, failure(null, 'NOT_FOUND', 'Not found.'));
    return;
  }
  const data = await file.load(version);
  response.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': file.cacheControl, 'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
  response.end(data);
}

server.on('error', error => {
  console.error('VRBridge startup failed:', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('Codex API:', `${cert ? 'https' : 'http'}://localhost:${server.address().port}`);
  console.log('Press Ctrl+C to stop VRBridge.');
});

function shutdown() {
  transport.close();
  server.close();
  server.closeAllConnections();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
