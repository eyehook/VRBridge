import { OperationError } from './operations.js';

const samples = { number: 1, boolean: false, string: '' };

function declared(map, key, field) {
  if (map && Object.hasOwn(map, key)) return samples[map[key]];
  throw new OperationError('INVALID_PARAMETERS', `${field} requires a typed cast match for ${JSON.stringify(key)}.`);
}

export function authoredHitContext(read, match) {
  return {
    read: (key, owner) => owner?.ref === 'hitOwner' ? declared(match?.ownerState, key, 'hitOwner') : read(key, owner),
    property: key => declared(match?.properties, key, 'hitProperty'),
  };
}

export function liveHitContext(read, hit) {
  return {
    read: (key, owner) => read(key, owner?.ref === 'hitOwner' ? hit.owner : owner),
    property: key => hit.properties[key],
  };
}

export function castRejection(cast, filter, state) {
  if (!cast || cast.unavailable.length) return 'trackingUnavailable';
  const { hit } = cast;
  if (!hit) return 'noHit';
  if (filter.volume) return hit.id === filter.volume ? null : 'volumeMismatch';
  for (const [key, type] of Object.entries(filter.match.ownerState ?? {})) {
    if (!hit.owner) return 'ownerMissing';
    if (state.type(key, hit.owner) !== type) return 'ownerStateMismatch';
  }
  for (const [key, type] of Object.entries(filter.match.properties ?? {})) {
    if (!hit.properties || !Object.hasOwn(hit.properties, key) || typeof hit.properties[key] !== type) return 'propertyMismatch';
  }
  return null;
}
