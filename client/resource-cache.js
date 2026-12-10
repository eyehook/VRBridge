export function createResourceCache(load, dispose) {
  const resources = new Map();
  return {
    acquire(id) {
      let entry = resources.get(id);
      if (!entry) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        entry = { users: 0, controller, ready: load(id, signal) };
        resources.set(id, entry);
      }
      entry.users++;
      return {
        ready: entry.ready,
        release() {
          if (--entry.users !== 0) return;
          resources.delete(id);
          entry.controller.abort();
          entry.ready.then(dispose, () => {});
        },
      };
    },
  };
}
