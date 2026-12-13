import { Vector3 } from 'three';
import { compilePath, createPathEvaluator } from './path-animation.js';
import { OperationError } from './operations.js';

export function validatePlayerAction(action) {
  if (action.type !== 'player.followPath') return;
  try {
    return compilePath(action);
  } catch (error) {
    throw new OperationError('INVALID_PARAMETERS', error.message);
  }
}

export function createPlayerMotion(place) {
  const evaluate = createPathEvaluator();
  const position = new Vector3();
  const playhead = { time: 0, direction: 1 };
  let ride;
  let placed = false;

  function stop() {
    ride = undefined;
  }

  function execute(action) {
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
  }

  return { execute, advance, stop, reset, get riding() { return Boolean(ride); }, get placed() { return placed; } };
}
