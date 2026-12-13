import { Box3, Matrix4 } from 'three';
import { setVolumeBounds } from './detection.js';

export function createSpatialQueries(resolve, overlap) {
  const queryFrame = new Matrix4();
  const queryBounds = new Box3();
  const padding = { padded: true };
  let sets = new Map();
  let entries = new Map();

  function sync(volumes) {
    const nextEntries = new Map();
    const nextSets = new Map();
    for (const [id, { definition }] of volumes) {
      const { querySets, anchor, shape } = definition;
      if (!querySets?.length) continue;
      const previous = entries.get(id);
      const entry = previous?.definition === definition ? previous : {
        definition, result: { id, anchor }, target: { targetShape: shape },
        frame: new Matrix4(), bounds: new Box3(),
      };
      nextEntries.set(id, entry);
      for (const set of querySets) {
        if (!nextSets.has(set)) nextSets.set(set, new Set());
        nextSets.get(set).add(entry);
      }
    }
    entries = nextEntries;
    sets = nextSets;
  }

  function query({ set, position, shape }) {
    const members = sets.get(set);
    const result = {
      source: 'runtime', matches: [], unavailable: [], indeterminate: [],
      members: members?.size ?? 0, boundsUpdated: 0, tested: 0,
    };
    if (!members) return result;
    queryFrame.makeTranslation(...position);
    setVolumeBounds(queryBounds, queryFrame, shape, padding);
    for (const entry of members) {
      const frame = resolve(entry.definition.anchor);
      if (!frame) {
        result.unavailable.push(entry.result);
        continue;
      }
      if (entry.bounds.isEmpty() || !entry.frame.equals(frame)) {
        entry.frame.copy(frame);
        setVolumeBounds(entry.bounds, entry.frame, entry.definition.shape);
        result.boundsUpdated++;
      }
      if (!queryBounds.intersectsBox(entry.bounds)) continue;
      result.tested++;
      const found = overlap(shape, queryFrame, entry.frame, entry.target);
      if (found === null) result.indeterminate.push(entry.result);
      else if (found) result.matches.push(entry.result);
    }
    return result;
  }

  return { sync, query };
}
