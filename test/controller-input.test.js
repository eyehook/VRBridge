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

test('thumbsticks use hysteresis, release on tracking loss and rearm after Admin', async () => {
  const registry = createRegistry();
  const dispatched = [];
  const input = createControllerInput(registry, () => {}, events => dispatched.push(...events));
  const call = (operation, params = {}) => registry.dispatch({ requestId: 'input', operation, params });
  const gamepad = {
    mapping: 'xr-standard',
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 6 }, () => ({ pressed: false })),
  };
  const source = { handedness: 'left', gamepad };
  const sample = (x, y, tracked = true) => {
    gamepad.axes[2] = x;
    gamepad.axes[3] = y;
    return input.sample([source], () => tracked).events;
  };
  const event = (direction, event) => ({ hand: 'left', direction, event });
  const inspect = async () => (await call('input.getThumbsticks')).result;

  assert.deepEqual(await inspect(), { left: { available: false }, right: { available: false } });
  assert.deepEqual(sample(0.8, 0), []);
  assert.deepEqual(sample(0, 0), []);
  assert.deepEqual(sample(0.64, -0.7), [event('up', 'enter')]);
  assert.deepEqual(sample(0.65, -0.5), [event('right', 'enter')]);
  assert.deepEqual(sample(0.46, -0.45), [event('up', 'exit')]);
  gamepad.buttons[3].pressed = true;
  assert.deepEqual(sample(0.5, 0), [{ hand: 'left', button: 3, event: 'press' }]);
  assert.deepEqual(await inspect(), {
    left: { available: true, x: 0.5, y: 0, pressed: true }, right: { available: false },
  });

  await call('input.setMode', { mode: 'admin' });
  assert.deepEqual(dispatched, [{ hand: 'left', button: 3, event: 'release' }, event('right', 'exit')]);
  assert.deepEqual(sample(-1, 0), []);
  await call('input.setMode', { mode: 'default' });
  assert.deepEqual(sample(-1, 0), []);
  assert.deepEqual(sample(0, 0), []);
  assert.deepEqual(sample(-1, 0), [event('left', 'enter')]);
  assert.deepEqual(sample(-1, 0, false), [event('left', 'exit')]);
  assert.deepEqual((await inspect()).left, { available: false });
  assert.deepEqual(sample(-1, 0), []);
  assert.deepEqual(sample(0, 0), []);
  assert.deepEqual(sample(0, 1), [event('down', 'enter')]);
  assert.deepEqual(input.sample([]).events, [event('down', 'exit')]);
  input.reset();
  assert.deepEqual((await inspect()).left, { available: false });
});
