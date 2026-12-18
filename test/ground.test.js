import assert from 'node:assert/strict';
import test from 'node:test';
import { RepeatWrapping, Scene, Texture, Vector2 } from 'three';
import { createGround } from '../client/ground.js';
import { createSceneRenderer } from '../client/scene.js';

test('flat floor applies live appearances and anchors an isolated tiling sampler to the world', async () => {
  const scene = new Scene();
  const source = new Texture();
  let acquired = 0;
  let released = 0;
  const textures = {
    acquire() {
      acquired++;
      return { ready: Promise.resolve(source), release: () => released++ };
    },
  };
  const ground = createGround(scene, textures);
  const render = createSceneRenderer(scene, new Map(), { ground, textures });
  const [floor, grid] = scene.children[0].children;

  async function setFloor(appearance) {
    assert.equal(await render({ type: 'scene.floor', floor: appearance }), 0);
  }
  assert.equal(grid.visible, true);
  await setFloor({ color: '#506437' });
  assert.equal(floor.material.color.getHexString(), '506437');
  assert.equal(grid.visible, false);

  await setFloor({ textureId: 'texture', tileSize: 2.5 });
  const map = floor.material.map;
  assert.notEqual(map, source);
  assert.notEqual(source.wrapS, RepeatWrapping);
  assert.equal(map.wrapS, RepeatWrapping);
  assert.equal(map.wrapT, RepeatWrapping);

  function tileAtFixedWorldPoint() {
    const { x, z } = floor.parent.position;
    map.updateMatrix();
    return map.transformUv(new Vector2(0.5 + (0.4 - x) / 120, 0.5 + (0.7 + z) / 120));
  }
  const original = tileAtFixedWorldPoint();
  ground.recenter(-17, 31);
  assert.ok(tileAtFixedWorldPoint().distanceTo(original) < 1e-12);
  await setFloor({ textureId: 'texture', tileSize: 4 });
  assert.equal(acquired, 1);
  assert.equal(map.repeat.x, 30);

  let disposed = false;
  map.addEventListener('dispose', () => { disposed = true; });
  await render({ type: 'scene.snapshot', objects: [] });
  assert.equal(disposed, true);
  assert.equal(released, 1);
  assert.equal(grid.visible, true);
  assert.equal(floor.material.map, null);
  assert.equal(floor.material.color.getHexString(), 'f4f1e8');
});

test('flat ground visibility composes with terrain and preserves its appearance', async () => {
  const scene = new Scene();
  const ground = createGround(scene);
  const render = createSceneRenderer(scene, new Map(), { ground });
  const [planeGroup] = scene.children;
  const color = '#506437';

  await render({ type: 'scene.snapshot', objects: [], floor: { color }, floorVisible: false });
  assert.equal(planeGroup.visible, false);
  ground.setTerrainActive(true);
  ground.setTerrainActive(false);
  assert.equal(planeGroup.visible, false);
  assert.equal(ground.material.color.getHexString(), color.slice(1));

  ground.setTerrainActive(true);
  await render({ type: 'scene.floorVisibility', visible: true });
  assert.equal(planeGroup.visible, false);
  ground.setTerrainActive(false);
  assert.equal(planeGroup.visible, true);
  assert.equal(ground.material.color.getHexString(), color.slice(1));

  await render({ type: 'scene.floorVisibility', visible: false });
  await render({ type: 'scene.snapshot', objects: [] });
  assert.equal(planeGroup.visible, true);
});

test('flat floor spans the fog range and preserves world tiling through distance changes', async () => {
  const scene = new Scene();
  const ground = createGround(scene, { acquire: () => ({ ready: Promise.resolve(new Texture()), release() {} }) });
  const group = scene.children[0];
  const floor = group.children[0];
  await ground.setAppearance({ textureId: 'stone', tileSize: 7 });
  const map = floor.material.map;
  function sample() {
    const uv = floor.geometry.attributes.uv;
    const span = floor.geometry.parameters.width * floor.scale.x;
    const point = new Vector2(uv.getX(0), uv.getY(0));
    point.x += (0.5 + (2 - group.position.x) / span) * (uv.getX(1) - uv.getX(0));
    point.y += (0.5 + (3 - group.position.z) / span) * (uv.getY(2) - uv.getY(0));
    map.updateMatrix();
    return map.transformUv(point);
  }
  const original = sample();
  ground.setViewDistance(100);
  ground.recenter(17, -5);
  assert.ok(floor.geometry.parameters.width * floor.scale.x / 2 > 100);
  assert.ok(sample().distanceTo(original) < 1e-5);
  assert.equal(group.children[1].visible, false);
  await ground.setAppearance(null);
  const lines = group.children[1].geometry.attributes.position;
  assert.equal(lines.getZ(4) - lines.getZ(0), 1);
  ground.setViewDistance(2000000);
  assert.ok(group.children[1].geometry.attributes.position.count < 5000);
  ground.setViewDistance(null);
  assert.equal(floor.scale.x, 200 / 120);
  assert.equal(group.children.length, 2);
});
