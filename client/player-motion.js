import { Vector3 } from 'three';
import { compilePath, createPathEvaluator } from './path-animation.js';
import { OperationError } from './operations.js';

export function resolveRide(action, paths) {
  if (!action.pathId) return action;
  const path = paths?.get(action.pathId)?.path;
  if (!path) throw new OperationError('PATH_NOT_FOUND', 'Unknown saved ride path.');
  return { type: action.type, motion: action.motion, path };
}

export function validatePlayerAction(action, paths) {
  if (action.type !== 'player.followPath') return;
  try {
    return compilePath(resolveRide(action, paths));
  } catch (error) {
    throw new OperationError('INVALID_PARAMETERS', error.message);
  }
}

export function createPlayerMotion(place) {
  const evaluate = createPathEvaluator();
  const position = new Vector3();
  const lastControlledPosition = new Vector3();
  const playhead = { time: 0, direction: 1 };
  let ride;
  let placed = false;
  let controlBinding;
  let controlPositionCurrent = false;

  function stop() {
    ride = undefined;
  }

  function execute(action) {
    if (controlBinding) {
      throw new OperationError('PLAYER_CONTROLLED', 'The player rig is bound to a control. Use control.setValue or remove the binding.');
    }
    if (action.type === 'player.stop') return stop();
    if (action.type === 'player.teleport') {
      ride = undefined;
      placed = true;
      place(position.fromArray(action.position), true);
      return;
    }
    const { duration } = validatePlayerAction(action);
    playhead.time = 0;
    evaluate(action, playhead, position);
    ride = { action, duration };
    placed = true;
    place(position, true);
  }

  function advance(dt) {
    if (!ride) return;
    playhead.time = Math.min(ride.duration, playhead.time + dt);
    evaluate(ride.action, playhead, position);
    place(position, false);
    if (playhead.time >= ride.duration) ride = undefined;
  }

  function reset() {
    stop();
    placed = false;
    controlPositionCurrent = false;
  }

  function followControl(binding, fraction, seek = false) {
    if (!binding) {
      controlBinding = undefined;
      controlPositionCurrent = false;
      return false;
    }
    const jump = seek || controlBinding !== binding || !controlPositionCurrent;
    if (controlBinding !== binding) stop();
    controlBinding = binding;
    const { atMin, atMax } = binding;
    position.set(
      atMin[0] + (atMax[0] - atMin[0]) * fraction,
      atMin[1] + (atMax[1] - atMin[1]) * fraction,
      atMin[2] + (atMax[2] - atMin[2]) * fraction,
    );
    if (controlPositionCurrent && lastControlledPosition.equals(position)) return false;
    controlPositionCurrent = true;
    lastControlledPosition.copy(position);
    placed = true;
    place(position, jump, true);
    return true;
  }

  return {
    execute, advance, stop, reset, followControl,
    get riding() { return Boolean(ride); },
    get controlled() { return Boolean(controlBinding); },
    get placed() { return placed; },
  };
}
