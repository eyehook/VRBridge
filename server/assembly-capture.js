import { Matrix4 } from 'three';
import { createTransformEvaluator } from '../client/animation.js';
import { geometryDefaults, geometryIssue } from '../client/api-schema.js';
import { behaviorCollections, isTimerAction, targetsSavedTimer } from '../client/behavior-schema.js';
import { leaves } from '../client/conditions.js';
import { invalid, OperationError } from '../client/operations.js';
import { stateDefinitions, stateId } from '../client/scene-state.js';
import { restoreAnimations, saveAnimations } from './animation.js';
import { changeParent, hierarchyIssue, worldMatrix } from './hierarchy.js';
import { descendants, visitBehavior } from './relationships.js';
import { planClone } from './scene-clone.js';

function reject(message) { throw new OperationError('INVALID_PARAMETERS', message); }

const kinds = { ...behaviorCollections, state: stateDefinitions };
const empty = () => Object.fromEntries(Object.keys(kinds).map(kind => [kind, new Map()]));
const copyOptions = { animations: true, behaviors: 'internal' };

function checkNode(node) {
  if (!['group', 'mesh'].includes(node.type) && !Object.hasOwn(geometryDefaults, node.type)) {
    reject(`Remove unsupported ${node.type} ${node.id} from the assembly.`);
  }
  if (node.geometry) {
    const issue = geometryIssue(node.type, node.geometry);
    if (issue) reject(issue);
  }
  if (Math.abs(Math.hypot(...node.rotation) - 1) > 0.001) reject('Assembly rotations must be unit quaternions.');
}

function checkBehavior(kind, { id, definition }) {
  if (kind === 'control' || kind === 'navigation' || kind === 'navMap') reject(`Remove unsupported ${kind} binding ${id} before capture.`);
  if (kind === 'trigger' && (definition.source.scope === 'temporary' ||
      leaves(definition.actions).some(a => isTimerAction(a.type) && !targetsSavedTimer(a)))) {
    reject(`Use saved timers instead of temporary timer names in trigger ${id}.`);
  }
}

// Start from the subtree. Follow saved timer bindings in both directions,
// then filter the original maps so discovery order never changes dispatch.
export function captureGroup(state, root, { triggers = [], timers = [] }, limits) {
  if (root.type !== 'group') reject('Capture requires a saved group.');
  if (root.parent) {
    for (let node = root; node.parent; node = state.objects.get(node.parent.id)) {
      if (node.parent.kind !== 'group') reject('Detach the tracked parent before capturing this group.');
    }
    const evaluator = createTransformEvaluator();
    const world = worldMatrix(root, state.objects, evaluator, () => [], 0);
    root = changeParent(root, null, world, new Matrix4(), evaluator, [], 0);
  }
  const objects = new Map();
  for (const id of [root.id, ...descendants(state.objects, root.id)]) {
    const node = id === root.id ? root : state.objects.get(id);
    checkNode(node);
    // Freeze the resolved appearance while sharing uploaded image and mesh assets.
    const { materialId, overrides, ...snapshot } = node;
    objects.set(id, snapshot);
  }
  const tracks = new Map([...state.tracks].filter(([, track]) => objects.has(track.targetId)));
  const sync = new Set([...tracks.values()].map(t => t.playerId).filter(Boolean));
  for (const track of state.tracks.values()) {
    if (sync.has(track.playerId) && !tracks.has(track.id)) reject('Include every target of synchronized animation ' + track.playerId);
  }
  const selected = new Set([...objects.keys(), ...tracks.keys()]);
  for (const [kind, ids] of [['trigger', triggers], ['timer', timers]]) {
    for (const id of ids) {
      if (!state.behaviors[kind].has(id)) reject('Unknown assembly ' + kind + ' ' + id);
      selected.add(id);
    }
  }
  const links = new Map();
  for (const kind of ['volume', 'physics', 'motion', 'pressable', 'control', 'navigation', 'trigger']) {
    for (const { id, definition } of state.behaviors[kind].values()) {
      const bound = [];
      visitBehavior(kind, definition, (type, obj, key, field) => {
        if (type === 'timer') bound.push(obj[key]);
        if (['state', 'trigger', 'timer', 'sound', 'path'].includes(type)) return;
        if (kind === 'navigation' && field !== 'target') return;
        if (selected.has(obj[key]) && (kind !== 'trigger' || field.startsWith('source.') ||
            ['manual', 'timer', 'update'].includes(definition.source.type))) selected.add(id);
      });
      if (bound.length) links.set(id, bound);
    }
  }
  let size;
  do {
    size = selected.size;
    for (const [id, bound] of links) {
      if (selected.has(id)) for (const timer of bound) selected.add(timer);
      const source = state.behaviors.trigger.get(id).definition.source;
      if (source.type === 'timer' && selected.has(source.timer)) selected.add(id);
    }
  } while (size !== selected.size);
  const behaviors = empty();
  for (const kind of Object.keys(kinds)) {
    for (const [key, row] of state.behaviors[kind]) {
      if (kind === 'state' ? !objects.has(row.owner?.id) : !selected.has(row.id)) continue;
      checkBehavior(kind, row);
      behaviors[kind].set(key, row);
    }
  }
  const counts = new Map();
  const allocate = kind => {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    return kind + counts.get(kind);
  };
  const blank = { objects: new Map(), collections: new Map(), tracks: new Map(), behaviors: empty(), paths: state.paths, nextId: 0 };
  const plan = planClone(blank, root, copyOptions, new Matrix4(), limits, { objects, tracks, behaviors }, allocate);
  return { self: plan.result.id, nodes: plan.copies, animations: saveAnimations(plan.tracks),
    behaviors: Object.fromEntries(Object.entries(plan.behaviors).map(([kind, rows]) => [kind, [...rows.values()]])) };
}

export function readCapture(template, paths) {
  const objects = new Map(), behaviors = empty();
  const ids = new Set();
  function local(kind, id) {
    if (!new RegExp('^' + kind + '[1-9][0-9]*$').test(id) || ids.has(id)) reject('Invalid or duplicate assembly key ' + id);
    ids.add(id);
  }
  for (const node of template.nodes) {
    local('node', node.id);
    checkNode(node);
    if (node.materialId || node.overrides || (!objects.size
      ? node.id !== template.self || node.type !== 'group' || node.parent
      : node.parent?.kind !== 'group' || !objects.has(node.parent.id))) reject('Invalid captured hierarchy or material binding.');
    objects.set(node.id, node);
  }
  const issue = hierarchyIssue(objects);
  if (issue) reject(issue);
  const tracks = restoreAnimations(template.animations, template.nodes, paths);
  for (const track of tracks.values()) {
    local('animation', track.id);
    if (track.playerId && !/^sync[1-9][0-9]*$/.test(track.playerId)) reject('Invalid assembly synchronization key.');
  }
  for (const [kind, schema] of Object.entries(kinds)) {
    const rows = template.behaviors[kind] ?? [];
    if (kind === 'gravitySettings' && rows.length) reject('Gravity belongs to the scene.');
    const error = invalid(rows, schema.list);
    if (error) reject('Invalid captured ' + kind + ': ' + error);
    for (const row of rows) {
      checkBehavior(kind, row);
      const key = kind === 'state' ? stateId(row.id, row.owner) : row.id;
      if (kind !== 'state') local(kind, key);
      else if (!objects.has(row.owner?.id) || behaviors.state.has(key)) reject('Invalid assembly state owner or duplicate field.');
      behaviors[kind].set(key, row);
    }
  }
  return { objects, tracks, behaviors };
}

export function dependencies(template) {
  const refs = new Map(), local = new Set();
  function add(kind, id, owner) {
    if (!id || (kind === 'state' ? local.has(owner?.id) : local.has(id))) return;
    const ref = { kind, id, ...(owner && { owner }) };
    refs.set(JSON.stringify(ref), ref);
  }
  for (const node of template.nodes) {
    local.add(node.id);
    add('model', node.modelId);
    add('mesh', node.meshId);
    add('texture', node.material?.textureId);
  }
  for (const track of template.animations ?? []) {
    local.add(track.id);
    add('clip', track.assetId);
    add('path', track.pathId);
  }
  for (const [kind, rows] of Object.entries(template.behaviors ?? {})) {
    if (kind !== 'state') for (const row of rows) local.add(row.id);
  }
  for (const [kind, rows] of Object.entries(template.behaviors ?? {})) {
    for (const row of rows) visitBehavior(kind, row.definition, (type, obj, key) =>
      add(type, obj[key], type === 'state' ? obj.owner : undefined));
  }
  return [...refs.values()];
}

export function instantiateCapture(state, template, label, transform, limits) {
  const source = readCapture(template, state.paths);
  const root = source.objects.get(template.self);
  source.objects.set(root.id, { ...root, ...transform });
  return planClone(state, root, { ...copyOptions, label }, new Matrix4(), limits, source);
}
