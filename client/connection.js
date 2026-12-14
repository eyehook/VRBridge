import { behaviorLiveOperations } from './behavior-schema.js';
import { particleStatsOperation } from './particle-schema.js';
import { inspectTransformOperation, parentSnapshotOperation, sceneLoadOperation } from './api-schema.js';
import { failure } from './protocol.js';

export function connectApplication({ version, registry, renderScene, onStatus }) {
  async function connect() {
    let socket;
    try {
      const startedAt = performance.now();
      const response = await fetch('/session', {
        headers: { 'X-VRBridge-Client': '1', 'X-VRBridge-Version': version },
      });
      if (response.status === 409) {
        onStatus(false, 'Reload to match bridge version');
        return;
      }
      if (!response.ok) throw new Error('Session bootstrap failed.');
      const receivedAt = performance.now();
      const { token, serverTime } = await response.json();
      renderScene.setClockOffset(serverTime - (startedAt + receivedAt) / 2);
      const url = new URL('/live', location.href);
      url.searchParams.set('version', version);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url, token);
    } catch {
      onStatus(false);
      setTimeout(connect, 1000);
      return;
    }

    socket.binaryType = 'arraybuffer';
    let binaryHeader;
    let sceneQueue = Promise.resolve();
    const active = new Map();
    const session = new AbortController();
    socket.addEventListener('open', () => onStatus(true, 'Loading scene…'));
    socket.addEventListener('message', async event => {
      let command;
      if (event.data instanceof ArrayBuffer) {
        if (!binaryHeader || binaryHeader.binaryBytes !== event.data.byteLength) {
          socket.close();
          return;
        }
        command = { ...binaryHeader, instances: new Uint8Array(event.data) };
        binaryHeader = undefined;
      } else {
        if (binaryHeader) {
          socket.close();
          return;
        }
        command = JSON.parse(event.data);
        if (command.binaryBytes !== undefined) {
          binaryHeader = command;
          return;
        }
      }
      const { requestId } = command;
      if (command.type === 'cancel') {
        active.get(requestId)?.abort();
        return;
      }
      if (!requestId) {
        if (!command.type?.startsWith('scene.')) return;
        sceneQueue = sceneQueue.then(async () => {
          if (session.signal.aborted) return;
          const errors = await renderScene(command, session.signal);
          if (!session.signal.aborted) {
            onStatus(true, errors ? `Connected · ${errors} scene item(s) could not load` : undefined);
          }
        }).catch(error => {
          if (!session.signal.aborted) {
            renderScene.sceneSyncFailed(error);
            if (command.type === 'scene.transaction') socket.close();
            console.error('VRBridge scene sync failed:', error);
            onStatus(true, 'Connected · scene could not load');
          }
        });
        return;
      }
      const controller = new AbortController();
      active.set(requestId, controller);
      const timer = setTimeout(() => controller.abort(), command.timeoutMs);
      try {
        if (Object.values(behaviorLiveOperations).some(({ name }) => name === command.operation) || command.operation === 'diagnostics.capture' ||
            command.operation === parentSnapshotOperation.name || command.operation === particleStatsOperation.name ||
            command.operation === inspectTransformOperation.name || command.operation === sceneLoadOperation.name) await sceneQueue;
        const result = await registry.dispatch(command, controller.signal);
        if (!controller.signal.aborted && socket.readyState === WebSocket.OPEN) {
          let payload;
          try {
            payload = JSON.stringify(result);
          } catch {
            payload = JSON.stringify(failure(requestId, 'EXECUTION_FAILED', 'The application result could not be serialized.'));
          }
          socket.send(payload);
        }
      } finally {
        clearTimeout(timer);
        active.delete(requestId);
      }
    });
    socket.addEventListener('close', () => {
      session.abort();
      for (const controller of active.values()) controller.abort();
      onStatus(false);
      setTimeout(connect, 1000);
    });
    socket.addEventListener('error', () => socket.close());
  }
  void connect();
}
