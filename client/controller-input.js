import { inputModeOperations, stickDirections, thumbsticksOperation } from './api-schema.js';

const unavailable = Object.freeze({ available: false });
const noSticks = Object.freeze({ left: unavailable, right: unavailable });
const engage = 0.65;
const release = 0.45;
const axis = value => Math.max(-1, Math.min(1, value));

export function createControllerInput(registry, leaveAdmin, dispatch = () => {}) {
  let adminEntries = 0;
  let mode = 'default';
  let previous = new Map();
  let previousSticks = new Map();
  let thumbsticks = noSticks;

  function stickExits(current, events) {
    for (const [source, directions] of previousSticks) {
      if (current?.has(source)) continue;
      directions.forEach((state, index) => {
        if (state === 'held') {
          events.push({ hand: source.handedness, direction: stickDirections[index], event: 'exit' });
        }
      });
    }
  }

  function releaseInputs() {
    const events = releases(previous);
    stickExits(null, events);
    dispatch(events);
  }

  function setMode(nextMode) {
    if (mode !== nextMode) {
      if (mode === 'default') releaseInputs();
      mode = nextMode;
      previous = new Map();
      previousSticks = new Map();
      if (mode === 'default') leaveAdmin();
      else adminEntries++;
    }
    return { mode };
  }

  const [getModeOperation, setModeOperation] = inputModeOperations;
  registry.registerDefinition(getModeOperation, () => ({ mode }));
  registry.registerDefinition(setModeOperation, ({ mode }) => setMode(mode));
  registry.registerDefinition(thumbsticksOperation, () => thumbsticks);

  function releases(states, current = new Map()) {
    const events = [];
    for (const [source, buttons] of states) {
      if (current.has(source)) continue;
      buttons.forEach((state, button) => {
        if (state === 'held') events.push({ hand: source.handedness, button, event: 'release' });
      });
    }
    return events;
  }

  function sample(inputSources, tracked = () => true) {
    const current = new Map();
    const currentSticks = new Map();
    const stickReadings = { ...noSticks };
    const presses = [];
    const edges = [];
    let left;
    let right;

    for (const source of inputSources) {
      if (source.gamepad?.mapping !== 'xr-standard') continue;
      if (source.handedness === 'left') left = source.gamepad;
      if (source.handedness === 'right') right = source;

      const lastButtons = previous.get(source);
      const buttons = Array.from(source.gamepad.buttons, ({ pressed }, button) => {
        const last = lastButtons?.[button];
        if (pressed && last === 'released') {
          presses.push({ source, button });
          edges.push({ hand: source.handedness, button, event: 'press' });
        }
        if (!pressed && last === 'held') edges.push({ hand: source.handedness, button, event: 'release' });
        if (!pressed) return 'released';
        return last === 'released' || last === 'held' ? 'held' : 'blocked';
      });
      current.set(source, buttons);

      const hand = source.handedness;
      const { axes } = source.gamepad;
      if (!Object.hasOwn(stickReadings, hand) || stickReadings[hand].available ||
          !Number.isFinite(axes?.[2]) || !Number.isFinite(axes[3]) || !tracked(source)) continue;
      const x = axis(axes[2]);
      const y = axis(axes[3]);
      stickReadings[hand] = { available: true, x, y, pressed: Boolean(source.gamepad.buttons[3]?.pressed) };
      if (mode !== 'default') continue;
      const priorDirections = previousSticks.get(source);
      const directions = [-x, x, -y, y].map((value, index) => {
        const prior = priorDirections?.[index];
        const direction = stickDirections[index];
        if (value <= release) {
          if (prior === 'held') edges.push({ hand, direction, event: 'exit' });
          return 'released';
        }
        if (prior === 'released' && value >= engage) {
          edges.push({ hand, direction, event: 'enter' });
          return 'held';
        }
        return prior ?? 'blocked';
      });
      currentSticks.set(source, directions);
    }
    const events = mode === 'default' ? edges.concat(releases(previous, current)) : [];
    if (mode === 'default') stickExits(currentSticks, events);
    previous = current;
    previousSticks = currentSticks;
    thumbsticks = stickReadings;

    const adminPressed = button => presses.some(press => press.source === right && press.button === button);
    return {
      left,
      right,
      events,
      thumbsticks,
      admin: mode === 'admin' ? {
        mark: adminPressed(4),
        settings: adminPressed(5),
        selectSettings: current.get(right)?.[0] === 'held',
        advanceMark: adminPressed(0),
        snapMark: current.get(right)?.[1] === 'held',
      } : null,
    };
  }

  function reset() {
    if (mode === 'default') releaseInputs();
    setMode('default');
    previous = new Map();
    previousSticks = new Map();
    thumbsticks = noSticks;
  }

  return { sample, reset, get admin() { return mode === 'admin'; }, get adminEntries() { return adminEntries; } };
}
