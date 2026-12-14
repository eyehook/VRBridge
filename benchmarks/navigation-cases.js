export const settings = {
  name: 'Routing fixtures', bounds: { min: [-2, -1, -2], max: [13, 4, 2] }, resolution: 0.5,
  profile: { height: 1.2, radius: 0.08, maxSlopeDegrees: 35, maxStep: 0.2, maxDrop: 0.35 },
};

export async function fixtures(call) {
  const box = (position, width, height, depth, walkable = false) =>
    call('scene.create', { type: 'box', position, geometry: { width, height, depth }, collidable: true, walkable });
  await box([0, 1, 0], 0.02, 2, 1.1);
  await box([4, 0.15, 0], 1.6, 0.3, 1.6, true);
  await box([8, 1.9, 0], 2, 0.2, 2, true);
  await box([11.12, 1, 0], 0.01, 2, 5);
  const { mapId } = await call('navigation.bake', settings);
  return [
    { start: [-1,0,0], destination: [1,0,0] },
    { start: [4,0.3,0], destination: [5,0,0] },
    { start: [5,0,0], destination: [4,0.3,0] },
    { start: [8,0,0], destination: [8,2,0], snapDistance: 3 },
    { start: [8,2,0], destination: [8.5,2,0] },
    { start: [10,0,0], destination: [12,0,0] },
    { start: [10,0,0], destination: [11.22,0,0], snapDistance: 0.24 },
    { start: [-1.25,0,-1.25], destination: [-0.9,0,-1.1] },
  ].map(params => ({ mapId, ...params }));
}
