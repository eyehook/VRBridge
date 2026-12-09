import { failure } from './protocol.js';

export function connectApplication({ registry, configure, onStatus, onEvent }) {
  let configured = false;
  async function connect() {
    let socket;
    try {
      const response = await fetch('/session', { headers: { 'X-VRBridge-Client': '1' } });
      if (!response.ok) throw new Error('Session bootstrap failed.');
      const { token, limits } = await response.json();
      if (!configured) {
        configure?.(limits);
        configured = true;
      }
      const url = new URL('/live', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url, token);
    } catch {
      onStatus(false);
      setTimeout(connect, 1000);
      return;
    }

    const active = new Map();
    socket.addEventListener('open', () => onStatus(true));
    socket.addEventListener('message', async event => {
      const command = JSON.parse(event.data);
      const { requestId } = command;
      if (command.type === 'cancel') {
        active.get(requestId)?.abort();
        return;
      }
      if (!requestId) {
        onEvent?.(command);
        return;
      }
      const controller = new AbortController();
      active.set(requestId, controller);
      const timer = setTimeout(() => controller.abort(), command.timeoutMs);
      try {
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
      for (const controller of active.values()) controller.abort();
      onStatus(false);
      setTimeout(connect, 1000);
    });
    socket.addEventListener('error', () => socket.close());
  }
  void connect();
}
