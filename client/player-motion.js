import { Matrix4, Quaternion, Vector3 } from 'three';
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

export function validateAttachment(action, lookup, tracks) {
  const reject = message => { throw new OperationError('INVALID_PARAMETERS', message); };
  const rotation = action.localTransform?.rotation;
  if (rotation && Math.abs(Math.hypot(...rotation) - 1) > 0.001) reject('Seat offset requires a unit quaternion.');
  const drive = action.suspendWithPlayer?.animationId;
  const track = tracks.get(drive);
  if (drive && !track) throw new OperationError('ANIMATION_NOT_FOUND', 'Unknown attachment drive animation.');
  const ancestors = new Set();
  let scale = 1;
  for (let id = action.targetId; id;) {
    const row = lookup(id);
    if (!row) throw new OperationError('OBJECT_NOT_FOUND', 'Attachment target is unavailable.');
    if (row.type !== 'group') reject('Attach the player to a group.');
    if (row.parent?.kind === 'reference') reject('A player-relative seat creates a tracking cycle.');
    if (ancestors.has(id)) reject('Attachment hierarchy contains a cycle.');
    ancestors.add(id);
    scale *= row.scale;
    id = row.parent?.id;
  }
  if (Math.abs(scale - 1) > 1e-6) reject('Attachment requires unit world scale.');
  for (const animation of tracks.values()) {
    if (animation.property === 'scale' && ancestors.has(animation.targetId)) reject('Seat ancestors cannot animate scale.');
  }
  if (drive && (!ancestors.has(track.targetId) || track.property !== 'position')) reject('Suspend a position track on the seat or an ancestor.');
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

  const rotation = new Quaternion(), scale = new Vector3(), heading = new Vector3();
  const up = new Vector3(0, 1, 0), offset = new Matrix4(), world = new Matrix4();
  let attachment, releaseReason, yaw = 0;

  function detach(reason, exit) {
    if (!attachment) return;
    attachment = undefined;
    releaseReason = reason;
    if (exit) position.fromArray(exit);
    place(position, true, false, rotation.setFromAxisAngle(up, yaw));
  }

  function sampleSeat(matrix, jump = false) {
    if (!attachment) return;
    if (!matrix) return detach('targetUnavailable');
    world.multiplyMatrices(matrix, offset).decompose(position, rotation, scale);
    heading.set(0, 0, -1).applyQuaternion(rotation);
    if (Math.hypot(heading.x, heading.z) > 1e-6) yaw = Math.atan2(-heading.x, -heading.z);
    placed = true;
    place(position, jump, false, rotation);
  }

  function stop() {
    detach('stopped');
    ride = undefined;
  }

  function execute(action) {
    if (controlBinding) {
      throw new OperationError('PLAYER_CONTROLLED', 'The player rig is bound to a control. Use control.setValue or remove the binding.');
    }
    if (action.type === 'player.detach') return detach('detached', action.position);
    if (action.type === 'player.stop') return stop();
    const profile = validatePlayerAction(action);
    detach(action.type);
    if (action.type === 'player.teleport') {
      ride = undefined;
      placed = true;
      place(position.fromArray(action.position), true);
      return;
    }
    const { duration } = profile;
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
    execute, advance, stop, reset, followControl, sampleSeat, detach,
    attach(action, matrix) {
      if (controlBinding) throw new OperationError('PLAYER_CONTROLLED', 'The player rig is bound to a control.');
      const local = action.localTransform ?? {};
      offset.compose(position.fromArray(local.position ?? [0, 0, 0]),
        rotation.fromArray(local.rotation ?? [0, 0, 0, 1]).normalize(), scale.setScalar(1));
      ride = releaseReason = undefined;
      attachment = action;
      yaw = 0;
      sampleSeat(matrix, true);
    },
    get attachment() { return attachment; },
    inspectSeat() {
      return attachment ? { attached: true, targetId: attachment.targetId, position: position.toArray(), rotation: rotation.toArray() }
        : { attached: false, ...(releaseReason && { releaseReason }) };
    },
    get riding() { return Boolean(ride || attachment); },
    get controlled() { return Boolean(controlBinding); },
    get placed() { return placed; },
  };
}
