import assert from 'node:assert/strict';
import test from 'node:test';
import { Object3D, Quaternion, Vector3 } from 'three';
import { createFrameProfiler } from '../client/frame-profiler.js';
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

test('height edits show all 41 steps and apply and save only when settings close', t => {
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
  const settings = { heightOffset: 0.5 };
  const commits = [];
  const storage = () => ({ setItem: (key, value) => commits.push({ key, value }) });
  const profiler = createFrameProfiler();
  profiler.record(0, 4, null, { calls: 7, triangles: 50 }, 2);
  profiler.setPaused(true);
  const options = {
    settings, profiler,
    commitSettings(draft) {
      Object.assign(settings, draft);
      applyHeightOffset(rig, settings.heightOffset);
      saveSettings(settings, storage);
    },
  };
  let modal = createAdminSettings(options);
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
  assert.equal(slider.node.value, 0.5);
  aim(slider, 0, false);
  for (let step = 0; step <= 40; step++) {
    aim(slider, step / 40, true);
    assert.equal(slider.node.value, step / 20);
    assert.equal(rig.position.y, 0.5);
  }
  assert.ok(drawn.includes('2.00 m'));
  aim(slider, 1, false);
  assert.equal(rig.position.y, 0.5);
  assert.deepEqual(commits, []);

  const debugTab = control('tabs', 'debug');
  aim(debugTab, 0.5, false);
  aim(debugTab, 0.5, true);
  aim(debugTab, 0.5, false);
  aim(debugTab, 0.5, false);
  assert.equal(debugTab.node.value, 'debug');
  assert.ok(drawn.includes('Paused while settings are open'));
  assert.ok(drawn.includes('1 scene frame'));
  const reset = control('resetProfile');
  aim(reset, 0.5, true);
  aim(reset, 0.5, false);
  assert.ok(drawn.includes('Close settings to collect a fresh sample.'));
  assert.equal(profiler.snapshot().frameCount, 0);
  assert.equal(profiler.snapshot().status, 'paused');

  modal.updateTranscript([{ role: 'user', text: 'While VR is selected' }]);
  assert.ok(!drawn.includes('While VR is selected'));
  const consoleTab = control('tabs', 'console');
  aim(consoleTab, 0.5, true);
  aim(consoleTab, 0.5, false);
  assert.ok(drawn.includes('While VR is selected'));
  modal.setOpen(false);
  assert.equal(rig.position.y, 2);
  assert.deepEqual(commits, [{ key: settingsKey, value: '{"heightOffset":2}' }]);
  modal.updateTranscript([{ role: 'assistant', text: 'While closed' }]);
  assert.ok(!drawn.includes('While closed'));
  modal.setOpen(true);
  assert.ok(drawn.includes('While closed'));
  modal.setOpen(false);
  assert.equal(commits.length, 1);
  modal = createAdminSettings(options);
  modal.setOpen(true);
  update(null, false);
  const reopenedSlider = control('height');
  assert.equal(reopenedSlider.node.value, 2);
  aim(reopenedSlider, 0, false);
  aim(reopenedSlider, 0, true);
  assert.equal(reopenedSlider.node.value, 0);
  modal.setOpen(false, { discard: true });
  assert.equal(rig.position.y, 2);
  assert.equal(commits.length, 1);
  modal.setOpen(true);
  assert.equal(control('height').node.value, 2);
});
