import { OperationError, wasEdited } from './operations.js';
import { behaviorLiveOperations } from './behavior-schema.js';

// A viewer-local overlay on authored playback. Removing a binding exposes the
// underlying animation again without sending playback updates over the socket.
export function createControls(pressables, playerMotion) {
  let states = new Map();
  let playerControl;
  const owners = new Map();

  function sync(rows = [], reset, edited) {
    const next = new Map();
    owners.clear();
    playerControl = undefined;
    for (const { id, definition } of rows) {
      const old = states.get(id);
      const signature = JSON.stringify(definition);
      const state = !reset && !wasEdited(edited, id) && old?.signature === signature ? old : {
        id, signature, definition, value: definition.initial, rate: 0, timing: null, bindings: [],
      };
      next.set(id, state);
      if (definition.playerPosition) playerControl = state;
      for (const key of definition.tracks) owners.set(key, state);
    }
    states = next;
  }

  function fraction({ definition: { min, max }, value }) {
    return (value - min) / (max - min);
  }

  function index() {
    for (const state of states.values()) state.bindings.length = 0;
  }

  function bind(track) {
    const state = owners.get(track.id);
    if (!state) return track;
    const playback = { ...track.playback, status: 'paused', phase: fraction(state) * track.duration };
    const bound = { ...track, playback, control: state };
    state.bindings.push(bound);
    return bound;
  }

  function set(state, value) {
    const { min, max } = state.definition;
    const next = Math.min(max, Math.max(min, value));
    if (next === state.value) return;
    state.value = next;
    const t = fraction(state);
    for (const track of state.bindings) track.playback.phase = t * track.duration;
    return true;
  }

  function advance(dt, thumbsticks) {
    let changed = false;
    for (const state of states.values()) {
      let rate = 0;
      for (const input of state.definition.inputs) {
        if (input.thumbstick) {
          const { hand, axis } = input.thumbstick;
          const stick = thumbsticks?.[hand];
          if (!stick?.available) continue;
          const value = stick[axis];
          const deadZone = input.deadZone ?? 0.15;
          const magnitude = Math.abs(value);
          if (magnitude > deadZone) {
            rate += input.rate * Math.sign(value) * (magnitude - deadZone) / (1 - deadZone);
          }
          continue;
        }
        const button = pressables.byId(input.pressable);
        if (!button?.activated) continue;
        rate += input.rate;
        if (button.events.has('press')) {
          state.timing = { pressable: input.pressable, ...button.timing, actionMs: performance.now(), firstChangedFrameMs: null };
        }
      }
      state.rate = rate;
      // Do not integrate an entire suspended browser interval on resumption.
      state.pending = false;
      if (rate && set(state, state.value + rate * Math.min(dt, 0.1))) {
        changed = true;
        const timing = state.timing;
        state.pending = timing?.firstChangedFrameMs === null &&
          pressables.byId(timing.pressable)?.activated;
      }
    }
    return changed;
  }

  function placePlayer(seek = false) {
    if (!playerMotion) return false;
    const moved = playerMotion.followControl(playerControl?.definition.playerPosition,
      playerControl ? fraction(playerControl) : 0, seek);
    if (moved && playerControl.pending) {
      playerControl.timing.firstChangedFrameMs = performance.now();
      playerControl.pending = false;
    }
    return moved;
  }

  // Compare evaluated properties before pivot and physical depression offsets.
  // A constant segment can advance its playhead without producing any change.
  function sample(tracks, evaluator) {
    if (!owners.size) return;
    for (const track of tracks) {
      const state = track.control;
      if (!state) continue;
      if (track.modelClip) {
        if (state.pending && track.previous !== undefined && track.previous !== track.playback.phase) {
          state.timing.firstChangedFrameMs = performance.now();
          state.pending = false;
        }
        track.previous = track.playback.phase;
        continue;
      }
      const value = evaluator[track.property];
      if (!track.previous) track.previous = value.clone();
      if (state.pending && !track.previous.equals(value)) {
        state.timing.firstChangedFrameMs = performance.now();
        state.pending = false;
      }
      track.previous.copy(value);
    }
  }

  function inspect({ id, value }) {
    const state = states.get(id);
    if (!state) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown viewer control.');
    if (value !== undefined) {
      set(state, value);
      if (state === playerControl) {
        state.pending = false;
        placePlayer(true);
      }
    }
    return { id, value: state.value, rate: state.rate, fraction: fraction(state), timing: state.timing };
  }

  function register(registry) {
    registry.registerDefinition(behaviorLiveOperations.inspectControl, inspect);
    registry.registerDefinition(behaviorLiveOperations.setControl, inspect);
  }
  return { sync, index, bind, advance, placePlayer, sample, register, owns: id => owners.has(id) };
}
