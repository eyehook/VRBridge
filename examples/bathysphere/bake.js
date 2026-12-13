import { Vector3, Color } from 'three';

// Flatten rigid assemblies while preserving seam vertices and indexed topology.
export function bake(root) {
  root.updateMatrixWorld(true);
  const positions = [], colors = [], indices = [];
  const v = new Vector3(), c = new Color();
  root.traverse(node => {
    if (!node.isMesh) return;
    const {index, attributes: {position, color}} = node.geometry;
    const base = positions.length / 3;
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld);
      positions.push(v.x, v.y, v.z);
      c.setRGB(1,1,1);
      if (color) c.fromBufferAttribute(color,i);
      c.multiply(node.material.color);
      colors.push(...c.toArray().map(n => Math.min(1,Math.max(0,n))));
    }
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      indices.push(base + (index ? index.getX(i) : i));
    }
  });
  if (positions.length > 65536*3) throw Error('Split assembly at vertex limit');
  const header = Buffer.alloc(16);
  header.write('VRBM');
  header.writeUInt16LE(1,4);
  header.writeUInt16LE(4,6);
  header.writeUInt32LE(positions.length/3,8);
  header.writeUInt32LE(indices.length/3,12);
  return Buffer.concat([header, Buffer.from(new Float32Array(positions).buffer),
    Buffer.from(new Float32Array(colors).buffer), Buffer.from(new Uint32Array(indices).buffer)]);
}
