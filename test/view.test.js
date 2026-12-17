import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera, Scene } from 'three';
import { createView } from '../client/view.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSky } from '../client/sky.js';

test('snapshot and live view changes preserve the sky and track terrain in automatic mode', async () => {
  const scene = new Scene();
  const desktop = new PerspectiveCamera(), xr = new PerspectiveCamera();
  const { setView, setBounds } = createView(scene, desktop, xr);
  const render = createSceneRenderer(scene, new Map(), { setView, setSky: createSky(scene) });
  const fog = { color: '#bacbd8', startDistance: 100, endDistance: 300 };
  await render({ type: 'scene.snapshot', objects: [], viewDistance: 350, fog,
    sky: { horizon: '#ffffff', overhead: '#0000ff' } });
  assert.equal(scene.children[0].material.fog, false);
  assert.deepEqual([scene.fog.near, scene.fog.far, scene.fog.color.getHexString()], [100, 300, 'bacbd8']);
  setBounds({ minX: 0, maxX: 300, minZ: 0, maxZ: 400 });
  assert.deepEqual([desktop.far, xr.far], [350, 350]);
  await render({ type: 'scene.view', viewDistance: null, fog: null });
  assert.equal(scene.fog, null);
  assert.deepEqual([desktop.far, xr.far], [550, 550]);
  setBounds(null);
  assert.deepEqual([desktop.far, xr.far], [30, 50]);
});
