import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, InstancedMesh, MeshStandardMaterial, PointLight, Scene } from 'three';
import { configureShadow, installShadows, renderCapture } from '../client/shadows.js';
import { createGround } from '../client/ground.js';
import { DirectionalLight, Matrix4, Vector3 } from 'three';
import { bakedTexture } from '../client/shadows.js';
import { decodeShadow, headerBytes } from '../client/shadow-format.js';
import { rasterize } from '../server/shadow-bake.js';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry } from '../client/operations.js';

test('point maps respect the cap, reuse stationary instances and isolate screenshot targets', () => {
  const scene = new Scene();
  const light = new PointLight(0xffffff, 1, 50);
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 5);
  mesh.castShadow = true;
  scene.add(light, mesh);
  const config = { quality: 'low', maxDistance: 12, updateHz: 30, softness: 1.5 };
  configureShadow(light, config);
  assert.equal(light.shadow.radius, -2.5);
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
    assert.equal(light.shadow.radius, -2.5);
    assert.equal(light.shadow.mapSize.x, 256);
  } }, scene);
  assert.equal(light.shadow, saved);
  configureShadow(light, { ...config, filter: 'nearest' });
  assert.equal(light.shadow.radius, 2.5);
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

const projection = { resolution: 64, maxDistance: 4, center: [0, 0, 0], direction: [0, 0, -1] };
const cube = { type: 'box', geometry: { width: 2, height: 2, depth: 2 }, matrix: new Matrix4().toArray() };

test('VRSM validates format, depth and instanced placement', async () => {
  const rows = new Map([[1, { position: [2, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }]]);
  const bytes = await rasterize({ projection, casters: [{ ...cube, rows }] });
  assert.deepEqual(decodeShadow(bytes), projection);
  assert.throws(() => decodeShadow(bytes.subarray(0, -1)));
  for (const offset of [0, 4, 6, 7, 8, 10, 12, 16, 40, 64]) {
    const invalid = Buffer.from(bytes);
    if (offset < 16) invalid[offset] = 99;
    else invalid.writeDoubleLE(NaN, offset);
    assert.throws(() => decodeShadow(invalid));
  }
  const depth = x => bytes.readUInt16LE(headerBytes + 2 * (32 * 64 + x));
  assert.equal(depth(32), 65535);
  assert.equal(depth(48), Math.round(0.625 * 65535));
  const asset = bakedTexture(bytes);
  assert.deepEqual(new Vector3(2, 0, 0).applyMatrix4(asset.matrix).toArray(), [0.75, 0.5, 0.5]);
});

test('baked lights share textures offline, skip shadow passes and release after the final user', async t => {
  const bytes = await rasterize({ projection, casters: [cube] });
  const scene = new Scene();
  const render = createSceneRenderer(scene);
  const registry = createRegistry();
  render.registerDiagnostics(registry);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(bytes);
  });
  const light = {
    kind: 'directional',
    color: '#ffffff',
    direction: projection.direction,
    intensity: 1,
    shadow: { mode: 'baked', shadowId: 'a'.repeat(64) },
  };
  const base = {
    type: 'light',
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
    visible: true,
    light,
  };
  const objects = [1, 2].map(i => ({ ...base, id: 'object-' + i }));
  await render({ type: 'scene.snapshot', objects, shadows: { enabled: true } });
  const [first, second] = scene.children.filter(o => o instanceof DirectionalLight);
  assert.equal(requests, 1);
  const texture = first.shadow.map.texture;
  assert.equal(texture, second.shadow.map.texture);
  let disposed = 0;
  texture.addEventListener('dispose', () => disposed++);
  const renderer = {
    shadowMap: {
      render() {
        assert.fail('Unexpected pass');
      },
    },
  };
  const stats = installShadows(renderer);
  renderer.shadowMap.render([first, second], scene);
  assert.equal(stats.updates, 0);
  renderCapture(
    {
      shadowMap: {},
      render() {
        assert.equal(first.shadow.needsUpdate, false);
        assert.equal(first.shadow.map.texture.image.data, texture.image.data);
      },
    },
    scene,
  );
  assert.equal(first.shadow.map.texture, texture);
  await render({ type: 'scene.upsert', object: { ...objects[0], position: [1, 0, 0] } });
  assert.equal(first.castShadow, false);
  await render({ type: 'scene.upsert', object: objects[0] });
  assert.equal(first.castShadow, true);
  assert.equal(requests, 1);
  await render({ type: 'scene.clear' });
  assert.equal(disposed, 1);
  globalThis.fetch.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await render({ type: 'scene.snapshot', objects: [objects[0]], shadows: { enabled: true } });
  const reply = await registry.dispatch({
    requestId: 'load',
    operation: 'diagnostics.sceneLoad',
    params: {},
  });
  assert.equal(reply.result.objects[0].resources[0].status, 'unavailable');
});

test('mixed lighting sends only dynamic lights to the depth pass as receivers move', async () => {
  const scene = new Scene();
  const asset = bakedTexture(await rasterize({ projection, casters: [cube] }));
  const baked = new DirectionalLight(),
    live = new PointLight();
  configureShadow(baked, { mode: 'baked', shadowId: 'a'.repeat(64) }, asset);
  configureShadow(live, { mode: 'dynamic', quality: 'low', maxDistance: 5, updateHz: 30 });
  const receiver = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 1);
  receiver.receiveShadow = true;
  scene.add(receiver, live, baked);
  const renderer = {
    info: { render: { calls: 0 } },
    shadowMap: {
      render(lights) {
        assert.deepEqual(lights, [live]);
        live.shadow.map = { dispose() {} };
        renderer.info.render.calls += 6;
      },
    },
  };
  let now = 0;
  const stats = installShadows(renderer, () => now);
  const sample = () => {
    scene.updateMatrixWorld();
    renderer.shadowMap.render([baked, live], scene);
    return new Vector3().setFromMatrixPosition(receiver.matrixWorld).applyMatrix4(baked.shadow.matrix).x;
  };
  assert.equal(sample(), 0.5);
  assert.equal(stats.calls, 6);
  receiver.position.x = 3;
  now = 80;
  assert.equal(sample(), 0.875);
  assert.equal(stats.calls, 0);
  assert.equal(baked.shadow.map.texture, asset.texture);
  asset.texture.dispose();
});

test('Admin coverage preview is temporary and baked sampling controls survive screenshots', async () => {
  const scene = new Scene();
  const render = createSceneRenderer(scene);
  const registry = createRegistry();
  render.registerDiagnostics(registry);
  const send = params => registry.dispatch({ operation: 'shadow.visualize', params });
  assert.ok((await send({ enabled: true, projection, dependencies: [], clipped: [] })).success);
  const overlay = scene.children.find(node => node.isLineSegments);
  assert.equal(overlay.visible, false);
  render.shadowAdmin(true);
  assert.equal(overlay.visible, true);
  render.shadowAdmin(false);
  assert.equal(overlay.visible, false);
  assert.ok((await send({ enabled: false })).success);
  assert.equal(overlay.parent, null);

  const light = new DirectionalLight();
  scene.add(light);
  const asset = bakedTexture(await rasterize({ projection, casters: [cube] }));
  configureShadow(light, { mode: 'baked', shadowId: 'b'.repeat(64), softness: 2, bias: -0.001, normalBias: 0 }, asset);
  renderCapture({ shadowMap: {}, render() {
    assert.equal(light.shadow.bias, -0.001);
    assert.equal(light.shadow.normalBias, 0);
    assert.equal(light.shadow.radius, -3);
  } }, scene);
  configureShadow(light, { mode: 'dynamic', maxDistance: 5, quality: 'low', updateHz: 15 });
  assert.equal(light.shadow.radius, -1);
  configureShadow(light, { ...light.userData.shadowConfig, filter: 'nearest' });
  assert.equal(light.shadow.radius, 1);
  asset.texture.dispose();
});
