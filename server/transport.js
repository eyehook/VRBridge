import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { failure, operationName, record } from '../client/protocol.js';
export const isLocal = request =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress) &&
  /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(request.headers.host ?? '');

export const sendJson = (response, status, value) => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
};

export const errorStatuses = new Map([
  ['SPAWN_NOT_FOUND', 404], ['SPAWN_CONTEXT_REQUIRED', 409], ['SPAWN_CAPACITY', 409], ['SPAWN_INITIALIZATION_FAILED', 500],
  ['NAVIGATION_STALE', 409], ['NAVIGATION_BUDGET', 413],
  ['POSITION_OWNED', 409], ['NO_INTERSECTION', 422], ['OUT_OF_RANGE', 422],
  ['POSITION_OUT_OF_BOUNDS', 422], ['CONTACT_UNAVAILABLE', 409], ['CONTACT_NORMAL_UNAVAILABLE', 409],
  ['NAVIGATION_LIMIT', 413], ['NAVIGATION_CONFLICT', 409], ['NAVIGATION_UNAVAILABLE', 409],
  ['PATH_NOT_FOUND', 404], ['PLAYER_UNAVAILABLE', 503], ['UNRESOLVED_ALIAS', 400],
  ['UNSUPPORTED_BATCH_OPERATION', 400], ['EXPORT_DIRECTORY_UNAVAILABLE', 500],
  ['MESH_LOAD_FAILED', 500], ['TEXTURE_LOAD_FAILED', 500], ['EXECUTION_FAILED', 500],
  ['PLAYER_CONTROLLED', 409], ['EMITTER_PAUSED', 409],
  ['OBJECT_NOT_FOUND', 404], ['OBJECT_LIMIT', 409], ['TRACKING_UNAVAILABLE', 503], ['MARK_UNAVAILABLE', 503], ['CAPTURE_NOT_FOUND', 404],
  ['ANIMATION_NOT_FOUND', 404], ['ASSEMBLY_NOT_FOUND', 404], ['MESH_NOT_FOUND', 404], ['INSTANCE_NOT_FOUND', 404], ['INSTANCE_LIMIT', 409],
  ['SOUND_NOT_FOUND', 404], ['SOUND_NAME_EXISTS', 409], ['SOUND_IN_USE', 409], ['SOUND_LIMIT', 409],
  ['INVALID_SOUND', 400], ['SOUND_SOURCE_UNAVAILABLE', 400], ['SOUND_UNAVAILABLE', 503], ['VOICE_LIMIT', 409],
  ['AUDIO_BLOCKED', 409], ['ANCHOR_UNAVAILABLE', 503], ['PLAYBACK_FAILED', 500], ['PAYLOAD_TOO_LARGE', 413],
  ['TEXTURE_NOT_FOUND', 404], ['TEXTURE_NAME_EXISTS', 409], ['INVALID_TEXTURE', 400], ['TEXTURE_SOURCE_UNAVAILABLE', 400],
  ['INVALID_GLB', 400], ['GLB_SOURCE_UNAVAILABLE', 404], ['EXPORT_EXISTS', 409], ['NO_EXPORTABLE_GEOMETRY', 400],
  ['INVALID_REQUEST', 400], ['INVALID_PARAMETERS', 400], ['UNKNOWN_OPERATION', 404],
  ['DISCONNECTED', 503], ['INTERRUPTED', 503], ['BUSY', 503], ['TIMEOUT', 504], ['INVALID_RESPONSE', 502],
]);
export const statusFor = result => result.success ? 200 :
  errorStatuses.get(result.error.code) ?? 500;

export function createTransport(server, { version, timeoutMs, maxResponseBytes, sceneSnapshot }) {
  const token = randomBytes(32).toString('base64url');
  const clients = new WebSocketServer({ noServer: true, maxPayload: maxResponseBytes });
  const pending = new Map();
  let active;
  const connected = () => active?.readyState === WebSocket.OPEN;

  server.on('upgrade', (request, socket, head) => {
    const origin = `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
    if (request.url?.split('?')[0] !== '/live' || !isLocal(request) || request.headers.origin !== origin ||
        request.headers['sec-websocket-protocol'] !== token) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (request.url !== `/live?version=${version}`) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
      return;
    }
    if (active) {
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
      return;
    }
    clients.handleUpgrade(request, socket, head, client => clients.emit('connection', client));
  });

  clients.on('connection', socket => {
    active = socket;
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
    }, 5000);
    heartbeat.unref();
    socket.on('pong', () => { alive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('message', (data, binary) => {
      if (binary) return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      const request = pending.get(message?.requestId);
      if (!request || request.socket !== socket) return;
      if (message.success === true && Object.hasOwn(message, 'result')) {
        request.finish({ requestId: message.requestId, success: true, result: message.result });
      } else if (message.success === false && /^[A-Z][A-Z_0-9]{0,63}$/.test(message.error?.code) &&
          typeof message.error?.code === 'string' && typeof message.error.message === 'string' &&
          message.error.message.length <= 1024) {
        const { code, message: detail } = message.error;
        request.finish(failure(message.requestId, code, detail));
      } else {
        request.finish(failure(message.requestId, 'INVALID_RESPONSE', 'The application returned an invalid response.'));
      }
    });
    socket.on('close', () => {
      clearInterval(heartbeat);
      if (active === socket) active = undefined;
      for (const [id, request] of pending) {
        if (request.socket === socket) request.finish(failure(id, 'INTERRUPTED', 'The application disconnected during execution.'));
      }
    });
    for (const [message, binary] of sceneSnapshot()) publishScene(message, binary);
  });

  function publishScene(message, binary) {
    const socket = active;
    if (socket?.readyState !== WebSocket.OPEN) return;
    const onSend = error => {
      if (error) socket.terminate();
    };
    socket.send(JSON.stringify(binary ? { ...message, binaryBytes: binary.byteLength } : message), onSend);
    if (binary) socket.send(binary, onSend);
  }

  function execute(operation, params, signal, captureId) {
    const requestId = randomUUID();
    const socket = active;
    if (!connected()) return Promise.resolve(failure(requestId, 'DISCONNECTED', 'No application is connected.'));
    if (pending.size >= 32) return Promise.resolve(failure(requestId, 'BUSY', 'Too many operations are in flight.'));
    return new Promise(resolve => {
      function finish(result) {
        clearTimeout(timer);
        pending.delete(requestId);
        signal?.removeEventListener('abort', abort);
        resolve(result);
      }
      function cancel(code, detail) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'cancel', requestId }));
        finish(failure(requestId, code, detail));
      }
      function abort() {
        cancel('INTERRUPTED', 'The HTTP requester disconnected.');
      }
      const timer = setTimeout(() => cancel('TIMEOUT', 'The application did not respond before the deadline.'), timeoutMs);
      pending.set(requestId, { socket, finish });
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      socket.send(JSON.stringify({ requestId, operation, params, timeoutMs, captureId }), error => {
        if (error) socket.terminate();
      });
    });
  }

  return {
    execute, connected, token, publishScene,
    close() {
      for (const socket of clients.clients) socket.terminate();
      clients.close();
    },
  };
}

export async function readRequest(request, response, maxBytes) {
  function reject(status, code, detail) {
    sendJson(response, status, failure(null, code, detail));
    return null;
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return reject(415, 'UNSUPPORTED_CONTENT_TYPE', 'Use application/json.');
  }
  const bytes = await readBody(request, response, maxBytes);
  if (!bytes) return null;
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {
    return reject(400, 'INVALID_REQUEST', 'The request body must be valid JSON.');
  }
  if (!record(data) || typeof data.operation !== 'string' || data.operation.length > 100 ||
      !operationName.test(data.operation) || !record(data.params ?? {}) ||
      (Object.hasOwn(data, 'params') && data.params === null) ||
      Object.keys(data).some(key => key !== 'operation' && key !== 'params')) {
    return reject(400, 'INVALID_REQUEST', 'Send an operation name and optional params object.');
  }
  return data;
}

export async function readBody(request, response, maxBytes) {
  const chunks = [];
  let length = 0;
  // Leave the socket open long enough to send a structured 413 before closing it.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) {
      response.setHeader('Connection', 'close');
      sendJson(response, 413, failure(null, 'PAYLOAD_TOO_LARGE', 'The request body exceeds the configured limit.'));
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}
