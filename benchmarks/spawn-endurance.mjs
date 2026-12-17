// Generate a single public API request. No driver is needed during playback.
import gallery from '../examples/shooting-gallery.json' with { type: 'json' };

export function enduranceRequest() {
  const operations = structuredClone(gallery.params.operations).filter(row => !['wall', 'wallVolume'].includes(row.as));
  for (const row of operations) {
    if (row.operation === 'group.create') row.params.position[1] = -10;
  }
  const ref = $ref => ({ $ref });
  const add = (operation, params, as) => operations.push({ operation, params, ...(as && { as }) });
  add('spawn.setLimits', { live: 32, perAssembly: 16, perFrame: 4 });
  add('timer.create', { delay: 12, autoStart: true }, 'expiry');
  add('trigger.create', { source: { type: 'timer', timer: ref('expiry') },
    actions: [{ type: 'spawn.despawn', target: { ref: 'self' } }] }, 'cleanup');
  for (const side of ['left', 'right']) {
    add('assembly.capture', { group: ref(side), name: side, timers: [ref('expiry')] }, side + 'Copy');
  }
  add('trigger.delete', { id: ref('cleanup') });
  add('timer.delete', { id: ref('expiry') });
  for (let i = 0; i < 8; i++) {
    add('timer.create', { delay: i * 0.5, interval: 18, autoStart: true }, 'wave' + i);
    const actions = Array.from({ length: 4 }, (_, j) => ({
      type: 'assembly.spawn', target: ref(i % 2 ? 'rightCopy' : 'leftCopy'),
      position: [(i - 3.5) * 1.2, 0, -4 - j * 2],
    }));
    add('trigger.create', { source: { type: 'timer', timer: ref('wave' + i) }, actions });
  }
  return { operation: 'scene.applyBatch', params: { operations } };
}

if (import.meta.main) console.log(JSON.stringify(enduranceRequest()));
