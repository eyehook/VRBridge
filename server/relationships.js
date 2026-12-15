import { conditionKeys } from '../client/conditions.js';
import { isTimerAction, targetsSavedTimer } from '../client/behavior-schema.js';
import { isStateAction, stateActionKeys } from '../client/scene-state.js';
import { groupParentId } from './hierarchy.js';
import { OperationError } from '../client/operations.js';

export function descendants(objects, root, recursive = true) {
  const children = new Map();
  for (const object of objects.values()) {
    const parent = groupParentId(object);
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(object.id);
  }
  const result = [...(children.get(root) ?? [])];
  if (recursive) for (const id of result) result.push(...(children.get(id) ?? []));
  return result;
}

// Only visit typed reference fields. Names, state literals and temporary
// timer names may be identical to IDs and must never be rewritten.
export function visitBehavior(kind, d, visit) {
  const anchor = (value, path) => {
    if (value?.ref === 'entity') visit('entity', value, 'id', path + '.id');
  };
  if (kind === 'navigation') {
    visit('entity', d, 'groupId', 'groupId');
    visit('navigationMap', d, 'mapId', 'mapId');
    anchor(d.destination, 'destination');
  }
  if (kind === 'volume') anchor(d.anchor, 'anchor');
  if (kind === 'motion' || kind === 'pressable') visit('entity', d, 'target', 'target');
  if (kind === 'control') {
    d.inputs.forEach((input, i) => {
      if (input.pressable) visit('pressable', input, 'pressable', `inputs[${i}].pressable`);
    });
    d.tracks.forEach((_, i) => visit('animation', d.tracks, i, `tracks[${i}]`));
  }
  if (kind !== 'trigger') return;
  const { source, actions } = d;
  for (const key of ['motion', 'volume', 'timer', 'animation', 'pressable', 'navigation']) {
    if (source[key] && source.scope !== 'temporary') visit(key, source, key, 'source.' + key);
  }
  if (source.key) visit('state', source, 'key', 'source.key');
  anchor(source.from, 'source.from');
  anchor(source.to, 'source.to');
  if (source.cast) {
    anchor(source.cast.from, 'source.cast.from');
    anchor(source.cast.to, 'source.cast.to');
    visit('volume', source.cast, 'volume', 'source.cast.volume');
  }
  source.exclude?.forEach((_, i) => visit('volume', source.exclude, i, `source.exclude[${i}]`));
  source.targets?.forEach((target, i) => anchor(target.anchor, `source.targets[${i}].anchor`));
  for (const id of conditionKeys(d.condition)) visit('state', { id }, 'id', 'condition');
  function walk(list, base) {
    list.forEach((action, i) => {
      const path = base + '[' + i + ']';
      if (action.type === 'flow.if') {
        for (const id of conditionKeys(action.condition)) visit('state', { id }, 'id', path + '.condition');
        walk(action.then, path + '.then');
        if (action.else) walk(action.else, path + '.else');
        return;
      }
      for (const field of ['position', 'destination']) {
        const point = action[field];
        anchor(point, path + '.' + field);
        if (point?.type === 'cast') {
          anchor(point.from, path + '.' + field + '.from');
          anchor(point.to, path + '.' + field + '.to');
        }
      }
      if (action.soundId) {
        visit('sound', action, 'soundId', `${path}.soundId`);
        anchor(action.anchor, `${path}.anchor`);
      }
      if (action.type === 'player.attach') {
        visit('entity', action, 'targetId', `${path}.targetId`);
        if (action.suspendWithPlayer) visit('animation', action.suspendWithPlayer, 'animationId',
          `${path}.suspendWithPlayer.animationId`);
      }
      if (action.pathId) visit('path', action, 'pathId', `${path}.pathId`);
      if (action.type === 'animation.crossfade') visit('animation', action, 'from', `${path}.from`);
      if (action.type === 'animation.crossfade' || action.type === 'animation.setLayer') {
        action.targets?.forEach((_, index) => visit('entity', action.targets, index, `${path}.targets[${index}]`));
      }

      if (isStateAction(action.type)) {
        for (const id of stateActionKeys(action)) visit('state', { id }, 'id', `${path}`);
      }
      if (typeof action.target !== 'string' || (isTimerAction(action.type) && !targetsSavedTimer(action))) return;
      const prefix = action.type.split('.')[0];
      visit(prefix === 'particles' ? 'entity' : prefix, action, 'target', `${path}.target`);
    });
  }
  walk(actions, 'actions');
}

export function relationships({ navigationMaps = [], objects, tracks, paths, behaviors, materials, collections, floor, sky, terrain }) {
  const edges = [], nodes = new Map();
  function node(kind, id) {
    if (!nodes.has(kind)) nodes.set(kind, new Set());
    nodes.get(kind).add(id);
    return (type, target, field) => {
      if (target === undefined) return;
      edges.push({ from: { kind, id }, to: { kind: type, id: target }, field });
    };
  }
  for (const o of objects.values()) {
    const link = node('entity', o.id);
    link('entity', groupParentId(o), 'parent.id');
    link('mesh', o.meshId, 'meshId');
    link('material', o.materialId, 'materialId');
    link('texture', o.material?.textureId, 'material.textureId');
    link('terrain', collections.get(o.id)?.recipe?.terrain?.terrainId, 'recipe.terrain.terrainId');
  }
  for (const { id, material } of materials.values()) node('material', id)('texture', material.textureId, 'textureId');
  for (const id of paths.keys()) node('path', id);
  for (const track of tracks.values()) {
    const link = node('animation', track.id);
    link('entity', track.targetId, 'targetId');
    link('path', track.pathId, 'pathId');
    link('sync', track.syncId, 'syncId');
  }
  for (const { summary, inputs } of navigationMaps) {
    const link = node('navigationMap', summary.mapId);
    for (const id of inputs.entities) link('entity', id, 'inputs.entities');
    for (const id of inputs.blockers) link('entity', id, 'inputs.blockers');
    for (const id of inputs.meshes) link('mesh', id, 'inputs.meshes');
    if (inputs.terrainId) link('terrain', inputs.terrainId, 'inputs.terrainId');
  }
  const env = node('environment', 'environment');
  env('texture', floor?.textureId, 'floor.textureId');
  env('texture', sky?.textureId, 'sky.textureId');
  env('terrain', terrain?.terrainId, 'terrain.terrainId');
  for (const [kind, rows] of Object.entries(behaviors)) {
    for (const { id, definition } of rows.values()) {
      const link = node(kind, id);
      visitBehavior(kind, definition, (type, obj, key, field) => link(type, obj[key], field));
    }
  }
  return { edges, inspect(kind, id) {
    const matches = ref => ref.kind === kind && ref.id === id;
    const inbound = edges.filter(edge => matches(edge.to));
    if (!nodes.get(kind)?.has(id) && !inbound.length) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown scene dependency.');
    return { inbound, outbound: edges.filter(edge => matches(edge.from)) };
  } };
}

export function deletionReport(deleted, before, after, tracks, nextTracks) {
  const removed = deleted.map(id => ({ kind: 'entity', id }));
  const rewritten = [];
  for (const id of tracks.keys()) if (!nextTracks.has(id)) removed.push({ kind: 'animation', id });
  for (const [kind, rows] of Object.entries(before)) {
    for (const [id, row] of rows) {
      const next = after[kind].get(id);
      if (!next) removed.push({ kind, id });
      if (kind !== 'trigger' || row === next) continue;
      const { actions, source } = row.definition;
      const removedActions = actions.flatMap((action, index) => next?.definition.actions.includes(action) ? [] : [index]);
      const removedTargets = (source.targets ?? []).flatMap((target, index) =>
        next?.definition.source.targets?.includes(target) ? [] : [index]);
      rewritten.push({ id, removedActions, removedTargets, deleted: !next });
    }
  }
  return { removed, rewritten };
}
