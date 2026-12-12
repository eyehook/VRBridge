import assert from 'node:assert/strict';
import test from 'node:test';
import { Object3D, Quaternion, Vector3 } from 'three';
import { createAdminSettings } from '../client/admin-settings.js';
import { applyHeightOffset, readSettings, saveSettings, settingsKey } from '../client/settings.js';

test('height settings default safely, normalize stored values, and round trip locally', () => {
  const data = new Map();
  const storage = () => ({
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  });
  for (const raw of [null, '{', '{"heightOffset":"0.50"}', '{"heightOffset":1e999}', '[]']) {
    data.set(settingsKey, raw);
    assert.deepEqual(readSettings(storage), { heightOffset: 0 });
  }
  for (const [value, expected] of [[0.526, 0.55], [3, 2], [-1, 0]]) {
    data.set(settingsKey, JSON.stringify({ heightOffset: value }));
    assert.deepEqual(readSettings(storage), { heightOffset: expected });
  }
  saveSettings({ heightOffset: 1.25 }, storage);
  assert.deepEqual(readSettings(storage), { heightOffset: 1.25 });
  const blocked = () => { throw new Error('blocked'); };
  assert.deepEqual(readSettings(blocked), { heightOffset: 0 });
  assert.doesNotThrow(() => saveSettings({ heightOffset: 1 }, blocked));
});

test('Tactile captures all 41 height steps while the rig moves and commits on release', t => {
  const drawn = [];
  const canvasContext = {
    fillRect() {}, scale() {},
    fillText(text) { drawn.push(String(text)); },
    measureText: () => ({ width: 14.4 }),
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { createElement: () => ({ getContext: () => canvasContext }) },
  });
  t.after(() => { delete globalThis.document; });

  const rig = new Object3D();
  rig.position.set(2, 0, -3);
  rig.rotation.y = Math.PI / 3;
  applyHeightOffset(rig, 0.5);
  const changes = [];
  const commits = [];
  const modal = createAdminSettings({
    heightOffset: 0.5,
    changeHeight(value) {
      changes.push(value);
      applyHeightOffset(rig, value);
    },
    commitHeight: value => commits.push(value),
  });
  const head = { position: new Vector3(0, 1.2, 0), orientation: new Quaternion() };
  const update = (pose, pressed) => modal.updateXR(head, rig.matrixWorld, pose, pressed, 0.02);
  const control = (id, option) => {
    let found;
    modal.scene.traverse(object => {
      const hit = object.userData.tactile;
      if (hit?.node.id === id && hit.option === option) found = hit;
    });
    assert.ok(found, id);
    return found;
  };
  function aim(hit, fraction, pressed) {
    modal.scene.updateMatrixWorld(true);
    const target = hit.mesh.localToWorld(new Vector3(
      (fraction - 0.5) * (hit.track ?? 0) / hit.mesh.scale.x, 0, 0,
    ));
    rig.worldToLocal(target);
    const position = new Vector3(0.1, 1.0, -0.2);
    const orientation = new Quaternion().setFromUnitVectors(
      new Vector3(0, 0, -1), target.sub(position).normalize(),
    );
    update({ transform: { position, orientation } }, pressed);
  }

  modal.setOpen(true);
  update(null, false);
  const slider = control('height');
  aim(slider, 0, true); // Ignore the press already held when opening.
  assert.deepEqual(changes, []);
  aim(slider, 0, false);
  for (let step = 0; step <= 40; step++) aim(slider, step / 40, true);
  assert.deepEqual(changes, Array.from({ length: 41 }, (_, step) => step / 20));
  assert.equal(rig.position.y, 2);
  assert.ok(drawn.includes('2.00 m'));
  assert.deepEqual(commits, []);
  aim(slider, 1, false);
  assert.deepEqual(commits, [2]);

  modal.updateTranscript([{ role: 'user', text: 'While VR is selected' }]);
  assert.ok(!drawn.includes('While VR is selected'));
  const consoleTab = control('tabs', 'console');
  aim(consoleTab, 0.5, true);
  aim(consoleTab, 0.5, false);
  assert.ok(drawn.includes('While VR is selected'));
  modal.setOpen(false);
  modal.updateTranscript([{ role: 'assistant', text: 'While closed' }]);
  assert.ok(!drawn.includes('While closed'));
  modal.setOpen(true);
  assert.ok(drawn.includes('While closed'));
});
