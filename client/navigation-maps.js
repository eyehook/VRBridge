import { validateGraph } from './navigation-format.js';
import { createRouter } from './navigation-route.js';

async function loadRouter(summary, { checksum, fingerprint }, signal) {
  const response = await fetch('/navigation/assets/' + checksum, { signal });
  if (!response.ok) throw new Error('Map download failed.');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (bytes.byteLength !== summary.byteLength ||
      Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== checksum) throw new Error('Map checksum mismatch.');
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  validateGraph(graph, summary, fingerprint);
  return createRouter(summary, graph);
}

// Bindings and the overlay share one verified router per loaded generation.
export function createNavigationMaps() {
  const entries = new Map();
  return {
    acquire(summary, asset) {
      const key = [summary.mapId, summary.generation, asset.checksum].join('/');
      let entry = entries.get(key);
      if (!entry) {
        const controller = new AbortController();
        entry = { controller, ready: loadRouter(summary, asset, controller.signal), users: 0 };
        entries.set(key, entry);
      }
      entry.users++;
      return { key, ready: entry.ready };
    },
    release({ key }) {
      const entry = entries.get(key);
      if (--entry.users === 0) {
        entry.controller.abort();
        entries.delete(key);
      }
    },
  };
}
