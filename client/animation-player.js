// A player owns one clock. Indexed channel views keep target lookup cheap in
// hierarchy, physics and rendering code. They share the same playback object.
export const playerId = channel => channel.playerId ?? channel.id;

export function indexPlayers(channels) {
  const players = new Map();
  for (const channel of channels) {
    const id = playerId(channel);
    let player = players.get(id);
    if (!player) {
      player = { id, loop: channel.loop, speed: channel.speed, startup: channel.startup ?? 'paused',
        duration: channel.duration, playback: channel.playback, channels: [] };
      players.set(id, player);
    }
    if (player.duration === undefined) player.duration = channel.duration;
    player.channels.push(channel);
  }
  return players;
}

export function initialPlayback({ startup = 'paused', speed }, now) {
  return { phase: 0, status: startup, anchor: startup === 'playing' ? now : 0, speed };
}

export function selectPlayers(players, channels, { id, targetId }) {
  if (id !== undefined) {
    const player = players.get(id) ?? players.get(channels.get(id)?.playerId);
    return player ? [player] : [];
  }
  const all = [...players.values()];
  return targetId === undefined ? all : all.filter(p => p.channels.some(c => c.targetId === targetId));
}

// One representation for the manifest, captured assemblies, snapshot and
// incremental messages. Geometry and samples remain channel-local references.
export function packPlayers(rows) {
  return [...indexPlayers(rows).values()].map(({ channels, speed, loop, ...player }) => ({
    ...player, ...(speed !== 1 && { speed }), ...(loop !== 'once' && { loop }),
    channels: channels.map(({ id, playerId, loop, speed, duration, startup, playback, easing, ...channel }) =>
      ({ ...(id !== player.id && { id }), ...(easing !== 'linear' && { easing }), ...channel })),
  }));
}

export function unpackPlayers(players) {
  if (!Array.isArray(players)) throw new Error('Expected animation players.');
  const ids = new Set();
  const channels = [];
  for (const { id, channels: members, ...clock } of players) {
    if (!id || ids.has(id) || !Array.isArray(members) || !members.length ||
        Object.keys(clock).some(key => !['loop','speed','duration','startup','playback'].includes(key))) {
      throw new Error('Invalid animation player.');
    }
    ids.add(id);
    for (const member of members) {
      if (['playerId','loop','speed','duration','startup','playback'].some(key => Object.hasOwn(member, key))) {
        throw new Error('Clock settings belong to the player.');
      }
      if ((!member.id || member.id === id) && members.length !== 1) throw new Error('Duplicate player and channel ID.');
      channels.push({ id, easing: 'linear', ...member, loop: 'once', speed: 1, ...clock, ...(member.id && member.id !== id ? { playerId: id } : {}) });
    }
  }
  if (channels.some(c => c.playerId && ids.has(c.id))) throw new Error('Ambiguous animation ID.');
  return channels;
}

export function mapPlayers(source, visit) {
  const body = { ...source };
  if (source.animations) body.animations = visit(source.animations);
  if (source.type === 'scene.animations') body.upsert = visit(source.upsert);
  if (source.assemblies) body.assemblies = source.assemblies.map(template =>
    template.animations ? { ...template, animations: visit(template.animations) } : template);
  if (source.type === 'scene.transaction') body.changes = source.changes.map(change => mapPlayers(change, visit));
  return body;
}
