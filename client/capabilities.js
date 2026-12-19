// Server stores use Maps, viewer snapshots use arrays. Both expose values().
export function teleportable(id, entity, tracks, behaviors) {
  const blocked = reason => ({ supported: false, reason });
  for (const track of tracks.values()) {
    if (track.targetId === id && track.property === 'position') return blocked('position animation');
  }
  for (const kind of ['motion', 'pressable']) {
    for (const { definition } of behaviors[kind]?.values() ?? []) {
      if (definition.target === id) return blocked(kind);
    }
  }
  let provider;
  for (const { definition: d } of behaviors.physics?.values() ?? []) {
    if (d.body === 'kinematic') continue;
    if (d.body === 'releasable') {
      if (d.target === id) return blocked('releasable body');
      continue;
    }
    if (d.target === id) {
      if (d.body === 'fixed') return blocked('fixed body');
      provider = 'physics';
    } else {
      for (let parent = entity(d.target)?.parent; parent?.kind === 'group'; parent = entity(parent.id)?.parent) {
        if (parent.id === id) return blocked('fixed or dynamic descendant');
      }
    }
  }
  for (const { definition } of behaviors.navigation?.values() ?? []) {
    if (definition.target !== id) continue;
    if (provider) return blocked('multiple position owners');
    provider = 'navigation';
  }
  return { supported: true, provider: provider ?? 'entity' };
}
