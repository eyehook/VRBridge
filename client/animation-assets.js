import { mapPlayers, unpackPlayers } from './animation-player.js';

// Only compiled samples and authored clip definitions are shared. In particular,
// never infer compiled samples from an asset ID (binding can change coordinates).
export function mapAnimationAssets(source, visit) {
  function tracks(rows) {
    return rows.map(row => row.keyframes === undefined ? row : { ...row, keyframes: visit(row.keyframes) });
  }
  function clips(rows) {
    return rows.map(row => ({ ...row, clip: visit(row.clip) }));
  }
  const result = { ...source };
  if (source.animations) result.animations = tracks(source.animations);
  if (source.type === 'scene.animations') result.upsert = tracks(source.upsert);
  if (source.assemblies) result.assemblies = source.assemblies.map(template => ({
    ...template,
    ...(template.animations && { animations: tracks(template.animations) }),
    ...(template.clips && { clips: clips(template.clips) }),
  }));
  if (source.clipAssets) result.clipAssets = clips(source.clipAssets);
  if (source.type === 'scene.transaction') result.changes = source.changes.map(change => mapAnimationAssets(change, visit));
  return result;
}

export function animationDecoder() {
  const cache = new Map();
  const identities = new WeakMap();
  function decode(message) {
    if (!message.animations && !message.assemblies && !message.changes && message.type !== 'scene.animations') return message;
    for (const [id, ref] of cache) if (!ref.deref()) cache.delete(id);
    const { animationData, ...body } = message;
    return mapAnimationAssets(mapPlayers(body, unpackPlayers), id => {
      if (typeof id !== 'string' || !animationData || !Object.hasOwn(animationData, id)) throw new Error('Missing animation samples.');
      const frames = cache.get(id)?.deref() ?? animationData[id];
      cache.set(id, new WeakRef(frames));
      identities.set(frames, id);
      return frames;
    });
  }
  function signature(track) {
    const id = identities.get(track.keyframes);
    if (track.keyframes && !id) throw new Error('Unregistered animation samples.');
    return JSON.stringify({ ...track, keyframes: id });
  }
  return { decode, signature };
}
