import { openSceneStorage } from '../server/scene-storage.js';
import { fileURLToPath } from 'node:url';
import { audio } from './audio-fixture.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Matrix4, Quaternion, Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

const gallery = new URL('../examples/duck-gallery/scene-data/scene.json', import.meta.url);
const limits = { maxObjects: 1000, maxDimension: 1000, maxScale: 1000 };
const forward = new Vector3(0, 0, -1);

test('the restored gallery transfers hands, hits moving ducks and refills off to the side offline', async t => {
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  const initial = (await openSceneStorage(fileURLToPath(new URL('.', gallery)))).initial;
  const findTrigger = name => initial.behaviors.trigger.find(row => row.definition.name === name).id;
  const filters = initial.behaviors.trigger.filter(row => row.definition.source.cast);
  const sparks = initial.objects.filter(o => o.particles);
  assert.equal(sparks.length, 1);
  const emitter = sparks[0].id;
  const { soundId } = filters[0].definition.actions[2];
  for (const { definition } of filters) {
    assert.deepEqual(definition.actions.map(a => a.type), ['animation.play', 'particles.burst', 'sound.play']);
    assert.equal(definition.actions[1].target, emitter);
  }
  const path = new URL('sounds/' + soundId + '/', gallery);
  const clip = JSON.parse(await readFile(new URL('sound.json', path)));
  const context = audio();
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/sounds/' + soundId);
    return new Response(await readFile(new URL('audio', path)));
  });
  const state = createSceneState(limits, {
    initial, sounds: new Map([[soundId, clip]]), save: () => assert.fail('Runtime actions must not write to disk.'), publish() {},
  });
  const scene = new Scene();
  const left = { status: 'current', matrix: new Matrix4() };
  const right = { status: 'current', matrix: new Matrix4() };
  const headset = { status: 'current', matrix: new Matrix4() };
  const render = createSceneRenderer(scene, new Map([['leftController', left], ['rightController', right], ['headset', headset]]),
    { createAudioContext: () => context });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  for (const message of state.snapshot()) await render(...message);
  render.activateAudio();
  const tick = (ms, hand) => {
    clock += ms;
    render.tick(clock, hand ? [{ hand, event: 'press', button: 0 }] : []);
  };
  const inspect = async name => {
    const result = await registry.dispatch({ operation: 'trigger.inspect', params: { id: findTrigger(name) } });
    assert.equal(result.success, true, JSON.stringify(result.error));
    return result.result;
  };
  const node = name => scene.getObjectByName(name);
  const gripPitch = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 4);
  const aim = (grip, point, x = 0) => {
    const origin = new Vector3(x, 1.58, 0);
    const pointing = new Quaternion().setFromUnitVectors(forward, point.clone().sub(origin).normalize());
    grip.matrix.makeRotationFromQuaternion(pointing.multiply(gripPitch));
    grip.matrix.setPosition(origin);
  };

  tick(90);
  tick(1730);
  const duck = node('Duck 1 hitbox');
  const original = duck.getWorldPosition(new Vector3());
  assert.ok(original.x > -1.4 && original.x < -1);
  aim(left, original, -.15);
  aim(right, original, .15);
  assert.equal(node('Right hand toy blaster').visible, true);
  assert.equal(node('Left hand toy blaster').visible, false);

  tick(0, 'left');
  assert.equal(node('Left hand toy blaster').visible, true);
  assert.equal(node('Right hand toy blaster').visible, false);
  assert.equal((await inspect('Tip duck0 from left hand')).last, null);
  assert.equal(node('left shot effects').visible, false);

  tick(0, 'left');
  const hit = (await inspect('Tip duck0 from left hand')).last;
  assert.equal(hit.match.anchor.id, initial.objects.find(obj => obj.label === 'Duck 1 hitbox').id);
  assert.equal(hit.completed, 3);
  assert.equal(context.sources.length, 1);
  const result = { position: hit.match.position, requested: 12, spawned: 12, skipped: 0 };
  assert.deepEqual(hit.bursts, [{ index: 1, target: emitter, ...result }]);
  assert.deepEqual(render.particleStats(emitter).lastBurst, result);
  const { position } = scene.getObjectByProperty('isPoints', true).geometry.attributes;
  const checkOrigins = () => {
    for (let i = 0; i < 12; i++) {
      assert.deepEqual(new Vector3().fromBufferAttribute(position, i).toArray(), hit.match.position.map(Math.fround));
    }
  };
  checkOrigins();
  assert.ok(hit.match.distance > 3 && hit.match.distance < 4);
  assert.equal(node('left shot effects').visible, true);
  tick(40);
  assert.ok(node('left muzzle flash').scale.x > .28);
  tick(200);
  assert.equal(node('left shot effects').visible, false);
  assert.ok(node('Duck 1 hinge').rotation.x < -2);
  assert.ok(duck.getWorldPosition(new Vector3()).y < 1.3);
  checkOrigins();

  aim(left, new Vector3(0, 2.2, -3.94));
  tick(0, 'left');
  const miss = await inspect('Tip duck0 from left hand');
  assert.notEqual(miss.lastCast.hit?.id, hit.match.id);
  assert.deepEqual(miss.last, hit);

  tick(6140);
  assert.ok(node('Duck 1 carriage').getWorldPosition(new Vector3()).x < -1.8);
  assert.ok(Math.abs(node('Duck 1 hinge').rotation.x) < 1e-8);
  tick(1800);
  assert.ok(node('Duck 1 carriage').getWorldPosition(new Vector3()).x > -1.4);
  aim(left, duck.getWorldPosition(new Vector3()), -.15);
  tick(0, 'left');
  assert.ok((await inspect('Tip duck0 from left hand')).last.actionMs > hit.actionMs);

  left.status = 'lastKnown';
  tick(0, 'left');
  assert.equal((await inspect('Tip duck0 from left hand')).lastCast, null);
  const invoke = await registry.dispatch({ operation: 'trigger.invoke', params: { id: findTrigger('Tip duck0 from left hand') } });
  assert.equal(invoke.error.code, 'INVALID_PARAMETERS');
  assert.equal(fetch.mock.callCount(), 1);
});
