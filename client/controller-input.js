import { inputModeOperations } from './api-schema.js';

export function createControllerInput(registry, leaveAdmin, dispatch = () => {}) {
  let adminEntries = 0;
  let mode = 'default';
  let previous = new Map();

  function setMode(nextMode) {
    if (mode !== nextMode) {
      if (mode === 'default') dispatch(releases(previous));
      mode = nextMode;
      previous = new Map();
      if (mode === 'default') leaveAdmin();
      else adminEntries++;
    }
    return { mode };
  }

  const [getModeOperation, setModeOperation] = inputModeOperations;
  registry.registerDefinition(getModeOperation, () => ({ mode }));
  registry.registerDefinition(setModeOperation, ({ mode }) => setMode(mode));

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

  function sample(inputSources) {
    const current = new Map();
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
    }
    const events = mode === 'default' ? edges.concat(releases(previous, current)) : [];
    previous = current;

    const adminPressed = button => presses.some(press => press.source === right && press.button === button);
    return {
      left,
      right,
      events,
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
    if (mode === 'default') dispatch(releases(previous));
    setMode('default');
    previous = new Map();
  }

  return { sample, reset, get adminEntries() { return adminEntries; } };
}
