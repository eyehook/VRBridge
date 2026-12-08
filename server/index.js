import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { randomUUID, X509Certificate } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';

const {
  HOST = '127.0.0.1', PORT = '8080', TLS_CERT, TLS_KEY,
} = process.env;
if (Boolean(TLS_CERT) !== Boolean(TLS_KEY)) {
  throw new Error('Set both TLS_CERT and TLS_KEY to enable HTTPS.');
}
const secure = Boolean(TLS_CERT);
const port = Number(PORT);
if (!/^\d+$/.test(PORT) || !Number.isInteger(port) || port > 65535) {
  console.error('VRBridge: PORT must be a whole number from 0 to 65535.');
  process.exit(1);
}

let tlsOptions;
let certificate;
if (secure) {
  try {
    tlsOptions = { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) };
    certificate = new X509Certificate(tlsOptions.cert);
    const now = Date.now();
    if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) {
      throw new Error('Certificate is expired or not yet valid.');
    }
  } catch (error) {
    console.error('VRBridge HTTPS setup:', error.message, 'See the certificate setup in README.md.');
    process.exit(1);
  }
}
const timeoutMs = 3000;
const files = new Map([
  ['/', ['../client/index.html', 'text/html']],
  ['/client.js', ['../client/client.js', 'text/javascript']],
  ['/style.css', ['../client/style.css', 'text/css']],
  ['/three.module.js', ['../node_modules/three/build/three.module.js', 'text/javascript']],
  ['/three.core.js', ['../node_modules/three/build/three.core.js', 'text/javascript']],
].map(([path, [file, type]]) => [
  path, { type, data: readFileSync(new URL(file, import.meta.url)) },
]));

let requestedColor = '#ffffff';
let appliedColor = null;
const clients = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const pending = new Map();

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function deliver(color, recipients, complete = () => {}) {
  const commandId = randomUUID();
  const command = { type: 'color', commandId, color };
  if (recipients.size === 0) {
    complete(commandId, false, 'disconnected');
    return;
  }

  const timer = setTimeout(() => finish('timeout'), timeoutMs);
  function finish(reason) {
    clearTimeout(timer);
    pending.delete(commandId);
    report(reason);
  }

  let reported = false;
  function report(reason) {
    if (reported) return;
    reported = true;
    complete(commandId, reason === 'acknowledged', reason);
  }

  pending.set(commandId, { color, recipients, finish, report });
  for (const socket of recipients) {
    socket.send(JSON.stringify(command), (error) => {
      if (error) socket.terminate();
    });
  }
}

function isLocal(request) {
  const address = request.socket.remoteAddress;
  const host = request.headers.host ?? '';
  return !request.headers.origin &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address) &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
}

async function handle(request, response) {
  const path = request.url.split('?')[0];
  if (path === '/state' || path === '/color') {
    if (!isLocal(request)) {
      sendJson(response, 403, { error: 'Use curl on the Mac with a loopback URL.' });
      return;
    }
    const expectedMethod = path === '/state' ? 'GET' : 'POST';
    if (request.method !== expectedMethod) {
      response.setHeader('Allow', expectedMethod);
      sendJson(response, 405, { error: 'Method not allowed.' });
      return;
    }
    if (path === '/state') {
      sendJson(response, 200, { connected: [...clients.clients].some(socket => socket.readyState === WebSocket.OPEN), requestedColor, appliedColor });
      return;
    }
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      sendJson(response, 415, { accepted: false, error: 'Use application/json.' });
      return;
    }

    let body = '';
    request.setEncoding('utf8');
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) {
        sendJson(response, 413, { accepted: false, error: 'Request body is too large.' });
        return;
      }
    }

    let color;
    try {
      color = JSON.parse(body)?.color;
    } catch {
      sendJson(response, 400, { accepted: false, error: 'Invalid JSON.' });
      return;
    }
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
      sendJson(response, 400, { accepted: false, error: 'Use a six-digit RGB color such as #0000ff.' });
      return;
    }

    const requested = color.toLowerCase();
    const recipients = new Set([...clients.clients].filter(socket => socket.readyState === WebSocket.OPEN));
    const connected = recipients.size > 0;
    requestedColor = requested;
    console.log('Requested color', requested, 'for', recipients.size, 'client(s)');
    deliver(requested, recipients, (commandId, acknowledged, reason) => {
      console.log('Command', commandId, reason);
      sendJson(response, 200, { accepted: true, connected, acknowledged, commandId, requestedColor: requested, reason });
    });
    return;
  }

  const file = files.get(path);
  if (request.method !== 'GET' || !file) {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  response.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-store' });
  response.end(file.data);
}

const listener = (request, response) => {
  handle(request, response).catch((error) => {
    console.error(error);
    if (!response.headersSent && !response.destroyed) {
      sendJson(response, 500, { error: 'Unable to process request.' });
    }
  });
};
let server;
try {
  server = secure ? createHttpsServer(tlsOptions, listener) : createHttpServer(listener);
} catch (error) {
  console.error('VRBridge HTTPS setup:', error.message, 'Check the certificate and key in README.md.');
  process.exit(1);
}
server.on('upgrade', (request, socket, head) => {
  const origin = (secure ? 'https://' : 'http://') + request.headers.host;
  if (request.url !== '/live' || request.headers.origin !== origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  clients.handleUpgrade(request, socket, head, (client) => clients.emit('connection', client));
});

clients.on('connection', (socket) => {
  console.log('Client connected');
  socket.alive = true;
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', (error) => console.error('WebSocket error:', error.message));
  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    const command = pending.get(message?.commandId);
    if (message?.type !== 'ack' || !command?.recipients.has(socket) || message.color !== command.color) return;

    appliedColor = command.color;
    console.log('Acknowledged', message.commandId, appliedColor);
    command.recipients.delete(socket);
    command.report('acknowledged');
    if (command.recipients.size === 0) command.finish('acknowledged');
  });
  socket.on('close', () => {
    console.log('Client disconnected');
    for (const command of pending.values()) {
      if (command.recipients.delete(socket) && command.recipients.size === 0) {
        command.finish('disconnected');
      }
    }
  });
  deliver(requestedColor, new Set([socket]));
});

setInterval(() => {
  for (const socket of clients.clients) {
    if (!socket.alive) {
      socket.terminate();
      continue;
    }
    socket.alive = false;
    socket.ping();
  }
}, 5000).unref();

server.on('error', (error) => {
  const detail = error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Stop the other server or start with PORT=8090.`
    : error.message;
  console.error('VRBridge startup failed:', detail);
  process.exitCode = 1;
});

server.listen(port, HOST, () => {
  const { port: listeningPort } = server.address();
  const scheme = secure ? 'https' : 'http';
  console.log('Codex API:', `${scheme}://localhost:${listeningPort}`);
  if (secure && HOST === '0.0.0.0') {
    const addresses = Object.values(networkInterfaces()).flat()
      .filter(entry => entry.family === 'IPv4' && !entry.internal)
      .map(entry => entry.address);
    const certified = addresses.filter(address => certificate.checkIP(address));
    for (const address of certified) {
      console.log('Quest 3 browser:', `https://${address}:${listeningPort}/`);
    }
    if (certified.length === 0) {
      console.warn('No active LAN address matches the certificate. Check Wi-Fi and the certificate setup in README.md.');
      for (const address of addresses) {
        console.warn('LAN address (certificate needs updating):', `https://${address}:${listeningPort}/`);
      }
    }
  }
  console.log('Press Ctrl+C to stop VRBridge.');
});

function shutdown() {
  console.log('Stopping VRBridge…');
  server.close();
  for (const socket of clients.clients) {
    socket.close(1001, 'Bridge shutting down');
  }
  setTimeout(() => {
    for (const socket of clients.clients) socket.terminate();
    server.closeAllConnections();
  }, 1000).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
