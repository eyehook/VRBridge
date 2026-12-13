import { CapsuleGeometry, Mesh, MeshStandardMaterial } from 'three';

export const handPill = Object.freeze({ radius: 0.025, segmentLength: 0.07 });

export function createHandMarkers(rig) {
  const geometry = new CapsuleGeometry(handPill.radius, handPill.segmentLength, 6, 12);
  geometry.rotateX(Math.PI / 2);
  const material = new MeshStandardMaterial({ color: '#777777', roughness: 0.8 });
  const markers = new Map(['left', 'right'].map(side => {
    const mesh = new Mesh(geometry, material);
    mesh.visible = false;
    rig.add(mesh);
    return [side, mesh];
  }));

  return function update(frame, reference) {
    for (const mesh of markers.values()) mesh.visible = false;
    if (!frame || !reference) return;

    for (const input of frame.session.inputSources) {
      const mesh = markers.get(input.handedness);
      if (!mesh || mesh.visible || !input.gripSpace) continue;
      const pose = frame.getPose(input.gripSpace, reference);
      if (!pose) continue;
      mesh.position.copy(pose.transform.position);
      mesh.quaternion.copy(pose.transform.orientation);
      mesh.visible = true;
    }
  };
}
