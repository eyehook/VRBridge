import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

export async function fixture() {
  const rig = new T.Group();
  const bones = Array.from({ length: 64 }, (_, i) => {
    const bone = new T.Bone();
    bone.name = 'Joint' + i;
    bone.position.y = .02;
    return bone;
  });
  bones.forEach((bone, i) => (i ? bones[i-1] : rig).add(bone));
  const geometry = new T.BoxGeometry(.3, 1, .3, 4, 64, 4);
  const indices = [], weights = [];
  const positions = geometry.attributes.position;
  const shape = positions.clone();
  for (let i = 0; i < positions.count; i++) {
    const joint = Math.floor((positions.getY(i) + .5) * 62);
    indices.push(joint, joint+1, 0, 0);
    weights.push(.6, .4, 0, 0);
    shape.setX(i, positions.getX(i) * 1.1);
  }
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4));
  geometry.morphAttributes.position = [shape];
  const mesh = new T.SkinnedMesh(geometry, new T.MeshStandardMaterial());
  mesh.name = 'Body';
  rig.add(mesh);
  rig.updateMatrixWorld();
  mesh.bind(new T.Skeleton(bones));
  const animations = [1,-1].map(sign => new T.AnimationClip('Turn'+sign, 1, [
    ...bones.map(bone => new T.QuaternionKeyframeTrack(bone.name+'.quaternion',
      [0,1], [0,0,0,1,0,0,sign*Math.sin(.01),Math.cos(.01)])),
    new T.NumberKeyframeTrack('Body.morphTargetInfluences', [0,1], [0,1]),
  ]));
  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    async readAsArrayBuffer(blob) {
      this.result = await blob.arrayBuffer();
      this.onloadend();
    }
  };
  try {
    return await new GLTFExporter().parseAsync(rig, { binary: true, animations });
  } finally {
    if (previous) globalThis.FileReader = previous;
    else delete globalThis.FileReader;
  }
}
