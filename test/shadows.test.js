import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, InstancedMesh, MeshStandardMaterial, PointLight, Scene } from 'three';
import { configureShadow, installShadows, renderCapture } from '../client/shadows.js';
import { createGround } from '../client/ground.js';

test('point maps respect the cap, reuse stationary instances and isolate screenshot targets', () => {
  const scene = new Scene();
  const light = new PointLight(0xffffff, 1, 50);
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 5);
  mesh.castShadow = true;
  scene.add(light, mesh);
  const config = { quality: 'low', maxDistance: 12, updateHz: 30 };
  configureShadow(light, config);
  light.shadow.updateMatrices(light, 0);
  assert.equal(light.shadow.camera.far, 12);
  assert.equal(light.distance, 50);
  let time = 0, disposed = 0;
  const renderer = { info: { render: { calls: 12 } }, shadowMap: { render() {
    assert.ok(light.shadow.needsUpdate);
    light.shadow.map ??= { dispose() { disposed++; } };
    light.shadow.needsUpdate = false;
    renderer.info.render.calls += 6;
  } } };
  const stats = installShadows(renderer, () => time);
  function draw(at, calls) {
    time = at;
    scene.updateMatrixWorld();
    renderer.shadowMap.render([light], scene);
    assert.equal(stats.calls, calls);
  }
  draw(0, 6);
  draw(40, 0);
  mesh.instanceMatrix.needsUpdate = true;
  draw(41, 6);
  light.position.x++;
  draw(45, 0);
  draw(80, 6);
  mesh.visible = false;
  draw(120, 6);
  draw(160, 0);
  const saved = light.shadow;
  renderCapture({ shadowMap: {}, render() {
    assert.notEqual(light.shadow, saved);
    assert.equal(light.shadow.mapSize.x, 256);
  } }, scene);
  assert.equal(light.shadow, saved);
  configureShadow(light, null);
  assert.equal(disposed, 1);
  assert.equal(light.shadow.map, null);
});

test('floor lighting is reversible and retains authored color', async () => {
  const scene = new Scene();
  const ground = createGround(scene);
  const floor = scene.children[0].children[0];
  await ground.setAppearance({ color: '#123456' });
  ground.setReceiveShadow(true);
  assert.ok(floor.receiveShadow && floor.material.isMeshLambertMaterial);
  assert.equal(floor.material.color.getHexString(), '123456');
  ground.setReceiveShadow(false);
  assert.ok(!floor.receiveShadow && floor.material.isMeshBasicMaterial);
});
