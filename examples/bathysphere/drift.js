import { Group, Mesh, MeshBasicMaterial, OctahedronGeometry } from 'three';
import { bake } from './bake.js';
import { driftBandHeight, driftFrames } from './depth.js';

export function driftLayers() {
  const grain = new OctahedronGeometry(1);
  const layers = [
    { name: 'Plankton in the lamp beam', count: 260, color: 0xf2fbff,
      opacity: 0.65, center: [0, 1.2, -3.6], halfWidth: 3.5, halfDepth: 2, radius: 0.009 },
    { name: 'Searchlight scatter', count: 95, color: 0x97e6ff,
      opacity: 0.18, center: [-0.2, 1.2, -2.8], halfWidth: 0.65, halfDepth: 1.5, radius: 0.021 },
  ];
  return layers.map(({ name, count, color, opacity, center, halfWidth, halfDepth, radius }) => {
    const root = new Group();
    const material = new MeshBasicMaterial({ color });
    for (let index = 1; index <= count; index++) {
      const x = halfWidth * Math.sin(234 * index);
      const z = halfDepth * Math.sin(87 * index);
      const y = driftBandHeight * ((index * 0.618034) % 1 - 0.5);
      const scale = radius * (1 + 0.6 * Math.sin(41 * index));
      for (const band of [-1, 0, 1]) {
        const mote = new Mesh(grain, material);
        mote.position.set(x, y + band * driftBandHeight, z);
        mote.scale.setScalar(scale);
        root.add(mote);
      }
    }
    return { name, position: center, material: { opacity, roughness: 1 }, bytes: bake(root) };
  });
}

export function driftTrack(targetId) {
  return { targetId, property: 'position', loop: 'once', keyframes: driftFrames() };
}
