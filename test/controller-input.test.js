import assert from 'node:assert/strict';
import test from 'node:test';
import { createControllerInput } from '../client/controller-input.js';
import { createRegistry } from '../client/operations.js';

test('controller modes route fresh presses and block held buttons across transitions', async () => {
  const registry = createRegistry();
  let exits = 0;
  const input = createControllerInput(registry, () => exits++);
  const call = (operation, params = {}) => registry.dispatch({ requestId: 'input', operation, params });
  const buttons = Array.from({ length: 6 }, () => ({ pressed: false }));
  const gamepad = { mapping: 'xr-standard', buttons };
  const right = { handedness: 'right', gamepad };
  const sample = () => input.sample([right]);

  assert.deepEqual((await call('input.getMode')).result, { mode: 'default' });
  sample();
  buttons[5].pressed = true;
  assert.deepEqual(sample().events, [{ hand: 'right', button: 5, event: 'press' }]);
  assert.equal(sample().admin, null);

  assert.deepEqual((await call('input.setMode', { mode: 'admin' })).result, { mode: 'admin' });
  buttons[1].pressed = true;
  assert.deepEqual(sample().admin, { mark: false, settings: false, selectSettings: false, advanceMark: false, snapMark: false });
  buttons[5].pressed = false;
  buttons[1].pressed = false;
  sample();
  buttons[5].pressed = true;
  buttons[1].pressed = true;
  const adminSample = sample();
  assert.equal(adminSample.admin.settings, true);
  assert.equal(adminSample.admin.snapMark, true);
  assert.deepEqual(adminSample.events, []);
  assert.equal((await call('input.setMode', { mode: 'other' })).error.code, 'INVALID_PARAMETERS');

  assert.deepEqual((await call('input.setMode', { mode: 'default' })).result, { mode: 'default' });
  assert.equal(exits, 1);
  assert.deepEqual(sample().events, []);
  await call('input.setMode', { mode: 'admin' });
  input.reset();
  assert.equal(exits, 2);
  assert.deepEqual((await call('input.getMode')).result, { mode: 'default' });
});
