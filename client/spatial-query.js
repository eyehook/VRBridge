import { Box3, Matrix4, Ray, Sphere, Vector3 } from 'three';
import { resolvePosition } from './position.js';
import { OperationError } from './operations.js';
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
    for (const [id, volume] of volumes) {
      const { definition } = volume;
      const { querySets, anchor, shape } = definition;
      if (!querySets?.length) continue;
      const previous = entries.get(id);
      const entry = previous?.volume === volume ? previous : {
        volume, definition, result: { id, anchor }, target: { targetShape: shape },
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

  // Both operations sample current transforms and share the same bounds cache.
  function candidates(set, result, visit, exclude, endpoints) {
    const members = sets.get(set);
    result.members = 0;
    if (!members) return;
    for (const entry of members) {
      if (entry.volume.enabled === false) continue;
      result.members++;
      if (exclude?.includes(entry.result.id)) continue;
      if (endpoints && (sameAnchor(endpoints.from, entry.result.anchor) || sameAnchor(endpoints.to, entry.result.anchor))) continue;
      const frame = resolve(entry.definition.anchor);
      if (!frame) {
        result.unavailable.push(entry.result);
        continue;
      }
      if (entry.bounds.isEmpty() || !entry.frame.equals(frame)) {
        if (!frame.determinant()) {
          result.unavailable.push(entry.result);
          continue;
        }
        entry.frame.copy(frame);
        setVolumeBounds(entry.bounds, entry.frame, entry.definition.shape);
        result.boundsUpdated++;
      }
      if (!queryBounds.intersectsBox(entry.bounds)) continue;
      result.tested++;
      visit(entry);
    }
  }

  function query({ set, position, shape }) {
    const result = { source: 'runtime', matches: [], unavailable: [], indeterminate: [], boundsUpdated: 0, tested: 0 };
    queryFrame.makeTranslation(...resolvePosition(position, resolve, { cast }));
    setVolumeBounds(queryBounds, queryFrame, shape, padding);
    candidates(set, result, entry => {
      const found = overlap(shape, queryFrame, entry.frame, entry.target);
      if (found === null) result.indeterminate.push(entry.result);
      else if (found) result.matches.push(entry.result);
    });
    return result;
  }

  const start = new Vector3(), end = new Vector3(), point = new Vector3();
  const inverse = new Matrix4(), ray = new Ray(), sphere = new Sphere(), box = new Box3();
  const nearestNormal = new Vector3();
  const sameAnchor = (a, b) => a.ref === b.ref && a.id === b.id;

  function cast({ set, from, to, exclude }, endpoints) {
    const result = { source: 'runtime', hit: null, unavailable: [], boundsUpdated: 0, tested: 0 };
    start.fromArray(resolvePosition(from, resolve, { field: 'from' }));
    end.fromArray(resolvePosition(to, resolve, { field: 'to' }));
    queryBounds.set(start, start).expandByPoint(end);
    const length = start.distanceTo(end);
    let best = Infinity;
    let nearest;
    candidates(set, result, entry => {
      inverse.copy(entry.frame).invert();
      ray.origin.copy(start).applyMatrix4(inverse);
      ray.direction.copy(end).applyMatrix4(inverse).sub(ray.origin);
      const localLength = ray.direction.length();
      ray.direction.normalize();
      const shape = entry.definition.shape;
      const round = shape.type === 'sphere';
      if (round) sphere.radius = shape.radius;
      else {
        box.max.fromArray(shape.dimensions).multiplyScalar(0.5);
        box.min.copy(box.max).negate();
      }
      let fraction = 0;
      const startsInside = (round ? sphere : box).containsPoint(ray.origin);
      if (!startsInside) {
        if (!localLength || !(round ? ray.intersectSphere(sphere, point) : ray.intersectBox(box, point))) return;
        fraction = point.distanceTo(ray.origin) / localLength;
      }
      if (fraction > 1 || fraction >= best) return;
      best = fraction;
      nearest = entry;
      nearestNormal.set(0, 0, 0);
      if (!startsInside) {
        if (round) nearestNormal.copy(point).normalize();
        else {
          // The nearest local face determines the normal, with a stable axis order at edges.
          let axis = 0;
          for (let i = 1; i < 3; i++) {
            if (Math.abs(box.max.getComponent(i) - Math.abs(point.getComponent(i))) <
                Math.abs(box.max.getComponent(axis) - Math.abs(point.getComponent(axis)))) axis = i;
          }
          nearestNormal.setComponent(axis, point.getComponent(axis) < 0 ? -1 : 1);
        }
        nearestNormal.transformDirection(inverse.transpose());
      }
    }, exclude, endpoints);
    if (nearest) {
      const { owner, properties } = nearest.definition;
      result.hit = { ...nearest.result, ...(owner && { owner }), ...(properties && { properties }),
        distance: length * best, position: point.lerpVectors(start, end, best).toArray(),
        ...(nearestNormal.lengthSq() > 0 && { normal: nearestNormal.toArray() }) };
    }
    return result;
  }

  function castBetween(source, excludeEndpoints = false) {
    try {
      return cast(source, excludeEndpoints ? source : undefined);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      return null;
    }
  }

  function sight(source) {
    const result = castBetween(source, true);
    return result?.hit ? false : !result || result.unavailable.length ? null : true;
  }

  return { sync, query, cast, castBetween, sight };
}
