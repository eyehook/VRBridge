import {
  Box3,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  LineBasicMaterial,
  LineSegments,
  Vector3,
} from 'three';
import { object } from './operations.js';
import { shadowMatrix } from './shadow-format.js';

// One disposable line batch per preview. Geometry is sampled only on request.
export function shadowPreview(scene, managed) {
  let overlay;
  function clear() {
    if (!overlay) return;
    overlay.removeFromParent();
    overlay.geometry.dispose();
    overlay.material.dispose();
    overlay = undefined;
  }
  function show({ enabled, projection, dependencies, clipped }) {
    clear();
    if (!enabled) return { enabled };
    const vertices = [],
      colors = [];
    function line(a, b, color) {
      vertices.push(...a.toArray(), ...b.toArray());
      const rgb = new Color(color).toArray();
      colors.push(...rgb, ...rgb);
    }
    function box(corner, color) {
      const corners = Array.from({ length: 8 }, (_, i) => corner(i & 1, (i >> 1) & 1, i >> 2));
      corners.forEach((p, i) => {
        for (const bit of [1, 2, 4]) if (!(i & bit)) line(p, corners[i | bit], color);
      });
    }
    const world = shadowMatrix(projection).invert();
    const point = (x, y, z) => new Vector3(x, y, z).applyMatrix4(world);
    box(point, 0x44ddff);
    const tip = point(0.5, 0.5, 0.7);
    line(point(0.5, 0.5, 0.3), tip, 0xffef50);
    for (const x of [0.46, 0.54]) line(tip, point(x, 0.5, 0.62), 0xffef50);
    const selected = new Set(dependencies),
      outside = new Set(clipped);
    scene.updateMatrixWorld(true);
    for (const [id, { data, mesh }] of managed) {
      if (!data?.material || !mesh.isMesh) continue;
      const { min, max } = new Box3().setFromObject(mesh);
      if (!Number.isFinite(min.x)) continue;
      box(
        (x, y, z) => new Vector3(x ? max.x : min.x, y ? max.y : min.y, z ? max.z : min.z),
        outside.has(id) ? 0xff3040 : selected.has(id) ? 0x32ff86 : 0xff9830,
      );
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    overlay = new LineSegments(
      geometry,
      new LineBasicMaterial({ vertexColors: true, depthWrite: false, toneMapped: false }),
    );
    overlay.visible = false;
    scene.add(overlay);
    return { enabled };
  }
  return {
    clear,
    admin(active) {
      if (overlay) overlay.visible = active;
    },
    register(registry) {
      const ids = { type: 'array', items: { type: 'string' } };
      registry.register(
        'shadow.visualize',
        'Display shadow coverage in Admin.',
        object(
          { enabled: { type: 'boolean' }, projection: { type: 'object' }, dependencies: ids, clipped: ids },
          ['enabled'],
        ),
        object({ enabled: { type: 'boolean' } }, ['enabled']),
        show,
      );
    },
  };
}
