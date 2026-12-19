import { createHash } from 'node:crypto';
import { Vector3 } from 'three';
import { OperationError } from '../client/operations.js';
import { orthogonalTransform } from './hierarchy.js';
import { descendants, relationships } from './relationships.js';

function participants(state, kind) {
  const { edges } = relationships(state);
  const selected = new Set();
  const pending = new Set(edges.filter(e => e.from.kind === kind).map(e => e.from.id));
  const byOwner = new Map();
  for (const { from, to } of edges) {
    if (!byOwner.has(from.id)) byOwner.set(from.id, []);
    byOwner.get(from.id).push(to);
  }
  for (const id of pending) {
    for (const target of byOwner.get(id) ?? []) {
      if (target.kind === 'entity') selected.add(target.id);
      else if (['volume', 'navigation', 'navMap', 'physics', 'motion', 'pressable', 'animation'].includes(target.kind)) pending.add(target.id);
    }
  }
  return selected;
}

export function queryScene(state, params, revision, reference, matrixFor) {
  const { objects } = state;
  if (!Object.keys(params).length) return [...objects.values()];
  const { cursor, limit = 100, ...query } = params;
  const { subtree, recursive = true, fields, space = 'local', filter = {} } = query;
  const signature = revision + '.' + createHash('sha256').update(JSON.stringify(query)).digest('base64url') + '.';
  const start = cursor === undefined ? 0 : Number(cursor.slice(signature.length));
  if (cursor !== undefined && (!Number.isSafeInteger(start) || start < 0 || cursor !== signature + start)) {
    throw new OperationError('INVALID_PARAMETERS', 'Scene or query changed. Restart pagination without a cursor.');
  }
  const scope = subtree ? new Set(descendants(objects, reference(subtree).id, recursive)) : null;
  const { behavior, material, ...matches } = filter;
  const targets = behavior && participants(state, behavior);
  const rows = [...objects.values()].filter(o => (!scope || scope.has(o.id)) && (!targets || targets.has(o.id)) &&
    Object.entries(matches).every(([k, v]) => (k === 'name' ? o.name ?? o.label : o[k]) === v) &&
    (!material || o.material && Object.entries(material).every(([k, v]) =>
      (o.material[k] ?? null) === (k === 'color' || k === 'emissive' ? v.toLowerCase() : v))));
  const items = rows.slice(start, start + limit).map(o => {
    let result = o;
    if (space === 'world') {
      const matrix = matrixFor(o);
      const { rotation, scale } = orthogonalTransform(matrix);
      result = { ...o, position: new Vector3().fromArray(o.pivot ?? [0, 0, 0]).applyMatrix4(matrix).toArray(),
        rotation: rotation.toArray(), scale: o.type === 'group' ? scale.x : scale.toArray() };
    }
    return fields ? Object.fromEntries(fields.filter(k => Object.hasOwn(result, k)).map(k => [k, result[k]])) : result;
  });
  return { source: 'savedScene', space, revision, items,
    ...(start + limit < rows.length ? { next: signature + (start + limit) } : {}) };
}
