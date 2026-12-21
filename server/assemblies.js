import { randomUUID } from 'node:crypto';

import { geometryDefaults, geometryIssue } from '../client/api-schema.js';
import { invalid, object, OperationError } from '../client/operations.js';
import { behaviorCollections } from '../client/behavior-schema.js';
import { stateOwner, stateKey } from '../client/scene-state.js';
import { dependencies } from './assembly-capture.js';
import { clipParameters } from './animation.js';

const id = { type: 'string', maxLength: 64 };
const key = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const name = { type: 'string', minLength: 1, maxLength: 120 };
const array = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const limit = 64;

function without(fields, ...keys) {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)));
}

export function assemblyOperations(scene) {
  const group = scene.createGroup.parameters.properties;
  const position = group.position.oneOf[0];
  const material = object(without(scene.create.parameters.oneOf[0].properties.material.properties, 'textureId'));
  const node = { key, parent: key, position };
  const primitives = scene.create.parameters.oneOf.filter(schema => Object.hasOwn(geometryDefaults, schema.properties.type.enum[0]));
  const nodes = array({ oneOf: [
    object({ ...without(group, 'parent', 'children', 'label'), ...node, type: { enum: ['group'] } }, ['key', 'type']),
    ...primitives.map(({ properties }) => object({
      ...without(properties, 'materialId'), ...node, material,
    }, ['key', 'type'])),
  ] }, 128, 1);
  const clips = array(object({ key, clip: clipParameters }, ['key', 'clip']), 16);
  const template = { name, nodes, clips };
  const revision = { type: 'integer', minimum: 1 };
  const source = { group: name, triggers: array(id, 256), timers: array(id, 256) };
  const kinds = [...Object.keys(behaviorCollections), 'state'];
  const records = { type: 'array', items: { type: 'object' } };
  const captured = object({ id, name, revision, self: key, nodes: array(scene.get.response, 128, 1),
    animations: records, behaviors: object(Object.fromEntries(kinds.map(k => [k, records])), kinds.filter(k => !['physics', 'gravitySettings', 'navMap', 'navigation'].includes(k))) },
    ['id', 'name', 'revision', 'self', 'nodes', 'animations', 'behaviors']);
  const saved = object({ id, revision, ...template }, ['id', 'name', 'nodes', 'revision']);
  const response = { oneOf: [saved, captured] };
  const count = { type: 'integer', minimum: 0 };
  const summaries = object({ id, name, revision, nodeCount: count, clips: array(key, 16), trackCount: count,
    fields: array(object({ owner: key, key: stateKey, type: { enum: ['number', 'string', 'boolean'] } },
      ['owner', 'key', 'type']), 1024), behaviorCounts: { type: 'object', additionalProperties: count } },
    ['id', 'name', 'revision', 'nodeCount', 'clips', 'fields', 'trackCount', 'behaviorCounts']);
  return {
    create: { name: 'assembly.create', description: 'Save a local hierarchy of named groups, primitives and optional clip presets.',
      parameters: object(template, ['name', 'nodes']), response: saved },
    capture: { name: 'assembly.capture', description: 'Snapshot a saved group and its authored behaviors. Optionally include additional saved trigger and timer IDs.',
      parameters: object({ name, ...source }, ['name', 'group']), response: captured },
    replace: { name: 'assembly.replace', description: 'Replace a template from a saved group or declarative nodes, advancing its revision.',
      parameters: { oneOf: [object({ id, name, ...source }, ['id', 'group']), object({ id, ...template }, ['id', 'nodes'])] }, response },
    dependencies: { name: 'assembly.dependencies', description: 'List shared assets and external bindings required by this template.',
      parameters: object({ id }, ['id']), response: { type: 'array', items: object({ kind: key, id: stateKey, owner: stateOwner }, ['kind', 'id']) } },
    get: { name: 'assembly.get', description: 'Read the full definition of an assembly template.',
      parameters: object({ id }, ['id']), response },
    list: { name: 'assembly.list', description: 'List templates without expanding their nodes or clips.',
      parameters: object({}), response: array(summaries, limit) },
    delete: { name: 'assembly.delete', description: 'Delete a template. Created assemblies retain their independent scene data.',
      parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
    instantiate: { name: 'assembly.instantiate', description: 'Atomically create a template hierarchy with a named root, optional paint overrides and clip binding.',
      parameters: object({ id, label: group.label, position, rotation: group.rotation, scale: group.scale, clip: key,
        route: object(without(clipParameters.properties.route.properties, 'targetId'), ['path', 'motion']),
        paint: array(object({ key, material }, ['key', 'material']), 128) }, ['id', 'label']),
      response: object({ id, nodes: { type: 'object' }, clipId: id, ids: { type: 'object' } }, ['id', 'nodes']) },
  };
}

function reject(message) {
  throw new OperationError('INVALID_PARAMETERS', message);
}

function checkTemplate(template) {
  const known = new Map();
  for (const { key, type, parent, geometry, rotation } of template.nodes) {
    if (!known.size ? type !== 'group' || parent !== undefined : known.get(parent) !== 'group') {
      reject('Start with one root group. Each other node must name an earlier group as its parent.');
    }
    if (known.has(key)) reject('Assembly node keys must be unique.');
    known.set(key, type);
    const issue = geometryIssue(type, { ...geometryDefaults[type], ...geometry });
    if (issue) reject(issue);
    if (rotation && Math.abs(Math.hypot(...rotation) - 1) > 0.001) reject('Assembly rotations must be unit quaternions.');
  }
  const presets = new Set();
  for (const { key, clip } of template.clips ?? []) {
    if (presets.has(key)) reject('Assembly clip keys must be unique.');
    presets.add(key);
    if ([...clip.channels, ...(clip.route ? [clip.route] : [])].some(channel => !known.has(channel.targetId))) {
      reject('Assembly clip targets must name template nodes.');
    }
  }
}

function instantiateNodes(template, label, transform = {}, overrides = new Map()) {
  return template.nodes.map(({ key, parent, type, ...params }, index) => {
    const group = type === 'group';
    const local = parent ? { parent: { kind: 'group', id: { $ref: parent } } } : transform;
    const identity = group ? { label: index ? label + ' / ' + key : label }
      : { type, name: params.name ?? label + ' / ' + key };
    const material = overrides.has(key) ? { material: { ...params.material, ...overrides.get(key) } } : {};
    return { operation: group ? 'group.create' : 'scene.create', as: key,
      params: { position: [0, 0, 0], ...params, ...identity, ...local, ...material } };
  });
}

function bindClip(preset, route) {
  const bind = ({ targetId, ...fields }) => ({ ...fields, targetId: { $ref: targetId } });
  return { ...preset, channels: preset.channels.map(bind),
    ...(preset.route ? { route: bind({ ...preset.route, ...route }) } : {}) };
}

export function assemblyValidation(template) {
  return {
    nodes: instantiateNodes(template, 'Template validation'),
    clips: (template.clips ?? []).map(({ clip }) => ({ operation: 'animation.create', params: bindClip(clip) })),
  };
}

export function restoreAssemblies(saved, operations) {
  if (!Array.isArray(saved)) reject('Expected saved assembly array.');
  saved = saved.map(row => ({ revision: 1, ...row }));
  const issue = invalid(saved, array(operations.get.response, limit));
  if (issue) reject(issue);
  const templates = new Map();
  const names = new Set();
  for (const template of saved) {
    if (templates.has(template.id) || names.has(template.name)) reject('Duplicate saved assembly template.');
    if (!template.name.trim()) reject('Assembly names cannot be blank.');
    if (!template.self) checkTemplate(template);
    templates.set(template.id, template);
    names.add(template.name);
  }
  return templates;
}

export function registerAssemblies({ operations, registry, mutate, getTemplates, commit, transaction, validate, capture, instantiate }) {
  function find(id) {
    const template = getTemplates().get(id);
    if (!template) throw new OperationError('ASSEMBLY_NOT_FOUND', 'No template has that ID. Use assembly.list.');
    return template;
  }
  registry.registerDefinition(operations.get, ({ id }) => find(id));
  registry.registerDefinition(operations.dependencies, ({ id }) => dependencies(find(id)));
  registry.registerDefinition(operations.list, () => [...getTemplates().values()].map(template => {
    const { id, name, revision, nodes, clips = [], animations = [], behaviors = {} } = template;
    const fields = (behaviors.state ?? []).map(row =>
      ({ owner: row.owner.id, key: row.id, type: typeof row.definition.initial }));
    const behaviorCounts = Object.fromEntries(Object.entries(behaviors).map(([kind, rows]) => [kind, rows.length]));
    return { id, name, revision, nodeCount: nodes.length, clips: clips.map(clip => clip.key),
      fields, trackCount: animations.length, behaviorCounts };
  }));
  async function write({ id, name, group, ...params }, signal) {
    const previous = id === undefined ? null : find(id);
    name ??= previous?.name;
    if ((!previous && getTemplates().size >= limit) || !name.trim() ||
        [...getTemplates().values()].some(row => row.id !== id && row.name === name)) {
      reject('Supply a unique, nonblank template name. A scene can save up to 64 templates.');
    }
    const data = group === undefined ? params : await capture(group, params);
    const template = { ...data, name, id: id ?? randomUUID(), revision: (previous?.revision ?? 0) + 1 };
    const issue = invalid(template, operations.get.response);
    if (issue) reject(issue);
    if (!template.self) {
      checkTemplate(template);
      await validate(template, signal);
    }
    await commit(new Map(getTemplates()).set(template.id, template), signal);
    return template;
  }
  for (const operation of [operations.create, operations.capture, operations.replace]) mutate(operation, write);
  mutate(operations.delete, async ({ id }, signal) => {
    find(id);
    const next = new Map(getTemplates());
    next.delete(id);
    await commit(next, signal);
    return { id, deleted: true };
  });
  mutate(operations.instantiate, async ({ id, label, clip, route, paint = [], ...transform }, signal) => {
    const template = find(id);
    if (template.self) {
      if (clip || route || paint.length) reject('Captured assemblies accept only root placement and label overrides.');
      return instantiate(template, label, transform, signal);
    }
    const nodes = new Map(template.nodes.map(node => [node.key, node]));
    const overrides = new Map();
    for (const { key, material } of paint) {
      if (!nodes.has(key) || nodes.get(key).type === 'group' || overrides.has(key)) {
        reject('Paint overrides must name distinct primitive nodes.');
      }
      overrides.set(key, material);
    }
    const rows = instantiateNodes(template, label, transform, overrides);
    let clipAlias;
    if (clip !== undefined) {
      const preset = template.clips?.find(row => row.key === clip)?.clip;
      if (!preset) reject('Unknown assembly clip preset.');
      if (route && !preset.route) reject('Route overrides require a routed clip preset.');
      clipAlias = 'assemblyClip';
      while (nodes.has(clipAlias)) clipAlias += '_';
      rows.push({ operation: 'animation.create', as: clipAlias, params: bindClip(preset, route) });
    } else if (route) reject('Select a clip preset to override its route.');
    const { aliases } = await transaction(rows, signal, true);
    const clipId = clipAlias ? aliases[clipAlias] : undefined;
    if (clipAlias) delete aliases[clipAlias];
    return { id: aliases[template.nodes[0].key], nodes: aliases, ...(clipId ? { clipId } : {}) };
  });
}
