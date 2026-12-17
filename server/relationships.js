import { visitBehavior } from '../client/behavior-links.js';
import { ownerFields, stateId } from '../client/scene-state.js';
import { groupParentId } from './hierarchy.js';
import { OperationError } from '../client/operations.js';

export { visitBehavior };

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

export function relationships({ navigationMaps = [], templates, objects, tracks, paths, behaviors, materials, collections, floor, sky, terrain }) {
  const edges = [], nodes = new Map();
  function node(kind, id, owner) {
    if (!nodes.has(kind)) nodes.set(kind, new Set());
    nodes.get(kind).add(kind === 'state' ? stateId(id, owner) : id);
    return (type, target, field, targetOwner) => {
      if (target === undefined) return;
      edges.push({ from: { kind, id, ...ownerFields(owner) }, to: { kind: type, id: target, ...ownerFields(targetOwner) }, field });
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
  for (const id of templates?.keys() ?? []) node('assembly', id);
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
    for (const { id, definition, owner } of rows.values()) {
      const link = node(kind, id, owner);
      if (owner) link('entity', owner.id, 'owner.id');
      visitBehavior(kind, definition, (type, obj, key, field) => link(type, obj[key], field, type === 'state' ? obj.owner : undefined));
    }
  }
  return { edges, inspect(kind, id, owner) {
    const matches = ref => ref.kind === kind && ref.id === id && ref.owner?.id === owner?.id;
    const inbound = edges.filter(edge => matches(edge.to));
    if (!nodes.get(kind)?.has(kind === 'state' ? stateId(id, owner) : id) && !inbound.length) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown scene dependency.');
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
