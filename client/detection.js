import { BoxGeometry, ConeGeometry, EdgesGeometry, LineBasicMaterial, LineSegments, Matrix4, SphereGeometry, Triangle, Vector3 } from 'three';

const radiusAtBase = shape => shape.length * Math.tan(shape.halfAngle * Math.PI / 180);

export function volumeOutline(shape) {
  let geometry;
  if (shape.type === 'sphere') geometry = new SphereGeometry(shape.radius, 16, 8);
  if (shape.type === 'box') geometry = new BoxGeometry(...shape.dimensions);
  if (shape.type === 'cone') {
    geometry = new ConeGeometry(radiusAtBase(shape), shape.length, 24);
    geometry.rotateX(Math.PI / 2);
    geometry.translate(0, 0, -shape.length / 2);
  }
  const edges = new EdgesGeometry(geometry, 1);
  geometry.dispose();
  const outline = new LineSegments(edges, new LineBasicMaterial({ color: 0x00dddd }));
  outline.matrixAutoUpdate = false;
  return outline;
}

const tolerance = 1e-8;
const origin = new Vector3();
const faces = [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 3, 1], [1, 2, 3, 0]];

export function createSpatialTest() {
  const inverse = new Matrix4();
  const point = new Vector3();
  const direction = new Vector3();
  const local = new Vector3();
  const other = new Vector3();
  const closest = new Vector3();
  const candidate = new Vector3();
  const segment = new Vector3();
  const barycentric = new Vector3();
  const normal = new Vector3();
  const triangle = new Triangle();
  const simplex = [];
  const box = { type: 'box', dimensions: null };
  let best;
  let mask;
  const scratch = Array.from({ length: 4 }, () => new Vector3());

  function support(shape, matrix, axis, result, offset) {
    const e = matrix.elements;
    const { x, y, z } = axis;
    local.set(e[0]*x + e[1]*y + e[2]*z, e[4]*x + e[5]*y + e[6]*z, e[8]*x + e[9]*y + e[10]*z);
    if (shape.type === 'sphere') result.copy(local).normalize().multiplyScalar(shape.radius);
    if (shape.type === 'capsule') {
      const end = Math.sign(local.z) * shape.segmentLength / 2;
      result.copy(local).normalize().multiplyScalar(shape.radius);
      result.z += end;
    }
    if (shape.type === 'box') result.set(
      Math.sign(local.x) * shape.dimensions[0] / 2,
      Math.sign(local.y) * shape.dimensions[1] / 2,
      Math.sign(local.z) * shape.dimensions[2] / 2,
    );
    if (shape.type === 'cone') {
      const radial = Math.hypot(local.x, local.y);
      const radius = radiusAtBase(shape);
      result.set(0, 0, 0);
      if (radial * radius - local.z * shape.length > 0) {
        const factor = radial > 0 ? radius / radial : 0;
        result.set(local.x * factor, local.y * factor, -shape.length);
      }
    }
    if (offset) result.add(point.fromArray(offset));
    return result.applyMatrix4(matrix);
  }

  function consider(value, vertices) {
    const distance = value.lengthSq();
    if (distance >= best) return;
    best = distance;
    mask = vertices;
    closest.copy(value);
  }

  function reduce() {
    best = Infinity;
    mask = 0;
    const length = simplex.length;
    if (length === 4) {
      let outside = false;
      let volume = 0;
      for (const [a, b, c, d] of faces) {
        triangle.set(simplex[a], simplex[b], simplex[c]).getNormal(normal);
        const inner = segment.subVectors(simplex[d], simplex[a]).dot(normal);
        const zero = -simplex[a].dot(normal);
        if (Math.sign(inner) * zero < -tolerance) outside = true;
        volume = Math.max(volume, Math.abs(inner));
      }
      if (!outside && volume > tolerance) return true;
    }
    for (let a = 0; a < length; a++) {
      consider(simplex[a], 1 << a);
      for (let b = a + 1; b < length; b++) {
        segment.subVectors(simplex[b], simplex[a]);
        const t = -simplex[a].dot(segment) / segment.lengthSq();
        if (t > 0 && t < 1) consider(candidate.copy(simplex[a]).addScaledVector(segment, t), (1 << a) | (1 << b));
        for (let c = b + 1; c < length; c++) {
          triangle.set(simplex[a], simplex[b], simplex[c]);
          triangle.getNormal(normal);
          if (normal.lengthSq() === 0) continue;
          candidate.copy(normal).multiplyScalar(normal.dot(simplex[a]));
          if (triangle.getBarycoord(candidate, barycentric) &&
              barycentric.x > 0 && barycentric.y > 0 && barycentric.z > 0) {
            consider(candidate, (1 << a) | (1 << b) | (1 << c));
          }
        }
      }
    }
    for (let i = length - 1; i >= 0; i--) if (!(mask & (1 << i))) simplex.splice(i, 1);
    return best <= tolerance ** 2;
  }

  return function overlaps(shape, volume, target, { dimensions, offset, capsule }) {
    if (!dimensions && !capsule) {
      point.setFromMatrixPosition(target);
      if (offset) point.fromArray(offset).applyMatrix4(target);
      point.applyMatrix4(inverse.copy(volume).invert());
      if (shape.type === 'sphere') return point.lengthSq() <= shape.radius ** 2;
      if (shape.type === 'box') return shape.dimensions.every((size, i) => Math.abs(point.getComponent(i)) <= size / 2);
      const depth = -point.z;
      return depth >= 0 && depth <= shape.length && Math.hypot(point.x, point.y) <= depth * radiusAtBase(shape) / shape.length;
    }
    box.dimensions = dimensions;
    simplex.length = 0;
    direction.set(1, 0, 0);
    for (let i = 0; i < 48; i++) {
      let index = 0;
      while (simplex.includes(scratch[index])) index++;
      const vertex = scratch[index];
      support(shape, volume, direction, vertex);
      support(capsule ?? box, target, direction.negate(), other, offset);
      direction.negate();
      vertex.sub(other);
      if (vertex.dot(direction) < -tolerance) return false;
      if (simplex.some(previous => previous.distanceToSquared(vertex) <= tolerance ** 2)) return false;
      simplex.push(vertex);
      if (reduce()) return true;
      direction.copy(closest).normalize().negate();
    }
    return null;
  };
}
