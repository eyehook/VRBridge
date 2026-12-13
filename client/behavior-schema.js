import { stateActions, stateKey, stateLiveOperations } from './scene-state.js';
import { object } from './operations.js';
import { pathMotion, stickDirections, tuple, worldPath, worldPosition } from './api-schema.js';
import { parentReferences } from './parenting.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const boolean = { type: 'boolean' };
const positive = { type: 'number', minimum: 0.001, maximum: 1000 };
const time = { type: 'number', minimum: 0 };
const tagged = (key, value, fields = {}, optional = []) =>
  object({ [key]: { enum: [value] }, ...fields }, [key, ...Object.keys(fields).filter(field => !optional.includes(field))]);
const choices = (...schemas) => ({ oneOf: schemas });
const list = (items, maxItems = 256) => ({ type: 'array', items, maxItems });
const timerScope = { enum: ['saved', 'temporary'] };
const timerSchedule = {
  delay: { type: 'number', minimum: 0, maximum: 86400 },
  interval: { type: 'number', minimum: 0.05, maximum: 86400 },
};
const anchor = choices(tagged('kind', 'entity', { id }), tagged('kind', 'reference', { reference: { enum: parentReferences } }));
const target = object({ anchor, dimensions: tuple(3, positive), offset: tuple(3) }, ['anchor']);
const shape = choices(
  tagged('type', 'sphere', { radius: positive }),
  tagged('type', 'box', { dimensions: tuple(3, positive) }),
  tagged('type', 'cone', { length: positive, halfAngle: { type: 'number', minimum: 0.001, maximum: 89.9 } }),
);
const spatialFields = { event: { enum: ['enter', 'exit'] }, volume: id };
const source = choices(
  tagged('type', 'spatial', { ...spatialFields, target }),
  tagged('type', 'spatial', { ...spatialFields, targets: { ...list(target, 1024), minItems: 1 } }),
  tagged('type', 'controller', {
    hand: { enum: ['left', 'right'] }, event: { enum: ['press', 'release'] },
    button: { enum: ['trigger', 'grip', 'touchpad', 'thumbstick', 'primary', 'secondary'] },
  }),
  tagged('type', 'thumbstick', {
    hand: { enum: ['left', 'right'] }, direction: { enum: stickDirections }, event: { enum: ['enter', 'exit'] },
  }),
  tagged('type', 'pressable', { pressable: id, event: { enum: ['contact', 'press', 'release', 'cancel'] } }),
  tagged('type', 'timer', { timer: id, scope: timerScope }, ['scope']),
  tagged('type', 'animation', { animation: id, event: { enum: ['complete'] } }),
  tagged('type', 'stateThreshold', {
    key: stateKey, threshold: { type: 'number' }, direction: { enum: ['rising', 'falling', 'either'] },
  }),
  tagged('type', 'manual'),
);

export const isPlayerAction = type => type.startsWith('player.');
export const isTimerAction = type => type.startsWith('timer.');
export const targetsSavedTimer = ({ type, scope }) =>
  (type === 'timer.start' || type === 'timer.stop') && scope !== 'temporary';

export const actionSchema = choices(
  ...stateActions,
  { ...tagged('type', 'player.teleport', { position: worldPosition }),
    description: 'Set the player rig origin to an absolute world position in meters. Ends an active ride.' },
  { ...tagged('type', 'player.followPath', { path: worldPath, motion: pathMotion }),
    description: 'Move the player rig through an inline world path once using the given motion profile.' },
  { ...tagged('type', 'player.stop'),
    description: 'End an active ride at the current position.' },
  ...['animation.play', 'animation.pause', 'animation.resume', 'particles.play', 'particles.pause',
    'particles.resume', 'particles.reset'].map(type => tagged('type', type, { target: id })),
  tagged('type', 'animation.seek', { target: id, time }),
  tagged('type', 'timer.create', { target: id, ...timerSchedule }, ['interval']),
  tagged('type', 'timer.start', { target: id, scope: timerScope }, ['scope']),
  tagged('type', 'timer.stop', { target: id, scope: timerScope }, ['scope']),
  tagged('type', 'timer.delete', { target: id }),
  ...['particles.setEnabled', 'entity.setVisible', 'trigger.setEnabled'].map(type =>
    tagged('type', type, { target: id, value: boolean })),
);

const volume = object({ anchor, shape, debug: boolean }, ['anchor', 'shape']);
const description = (schema, text) => ({ ...schema, description: text });
const enabled = description(boolean, 'Defaults to true.');
const pressable = object({
  name: id, target: description(id, 'ID of a managed entity or group. One pressable per target.'),
  enabled, debug: description(boolean, 'Show the resting contact box. Defaults to false.'),
  shape: description(tagged('type', 'box', { dimensions: tuple(3, positive) }),
    'Local width, height, and depth. The box positive Z axis follows the depression axis.'),
  offset: description(tuple(3), 'Local box center relative to the target pivot. Defaults to [0,0,0].'),
  axis: description(tuple(3), 'Nonzero local depression direction, normalized on save.'),
  travel: description(positive, 'Maximum depression in world meters.'),
  threshold: description(positive, 'Activation in world meters, at or below travel.'),
  returnSpeed: description(positive, 'Return speed in world meters per second.'),
}, ['target', 'shape', 'axis', 'travel', 'threshold', 'returnSpeed']);
export const spatialTargets = source => source.targets ?? [source.target];
export const usesMatchedTarget = action => action.target?.ref === 'matchedTarget';
export const matchedTargetIssue = ({ source, actions }) =>
  actions.some(usesMatchedTarget) &&
  (source.type !== 'spatial' || spatialTargets(source).some(target => target.anchor.kind !== 'entity'))
    ? 'A matchedTarget action requires a spatial source with managed entity targets.' : null;

const triggerAction = choices(...actionSchema.oneOf, tagged('type', 'entity.setVisible', {
  target: tagged('ref', 'matchedTarget'), value: boolean,
}));
const trigger = object({
  name: id, source, actions: { ...list(triggerAction, 32), minItems: 1 },
  enabled: boolean, once: boolean, cooldown: time,
}, ['source', 'actions']);
const timer = object({ name: id, ...timerSchedule, autoStart: boolean }, ['delay']);

const scalar = { type: 'number', minimum: -1e9, maximum: 1e9 };
export const playerPositionBinding = object({ atMin: worldPosition, atMax: worldPosition }, ['atMin', 'atMax']);
const control = object({
  name: id, min: scalar, max: scalar, initial: scalar,
  inputs: { ...list(object({ pressable: id, rate: scalar }, ['pressable', 'rate']), 32), minItems: 1 },
  tracks: list(id),
  playerPosition: playerPositionBinding,
}, ['min', 'max', 'initial', 'inputs', 'tracks']);

const operation = (name, description, parameters, response) => ({ name, description, parameters, response });
const byId = object({ id }, ['id']);
export const behaviorCollections = Object.fromEntries(Object.entries({ volume, trigger, pressable, control, timer }).map(([kind, definition]) => {
  const saved = object({ id, definition }, ['id', 'definition']);
  return [kind, {
    saved, list: list(saved),
    operations: {
      create: operation(`${kind}.create`, `Create a saved ${kind} definition.`, definition, saved),
      update: operation(`${kind}.update`, `Replace a saved ${kind} definition.`, saved, saved),
      get: operation(`${kind}.get`, `Read a saved ${kind} definition.`, byId, saved),
      list: operation(`${kind}.list`, `List saved ${kind} definitions in creation order.`, object(), list(saved)),
      delete: operation(`${kind}.delete`, `Delete a saved ${kind} definition.`, byId, byId),
    },
  }];
}));
const runtime = { type: 'object' };
const nullableTime = { oneOf: [time, { type: 'null' }] };
const contactTiming = { contactMs: time, activationMs: nullableTime };
const controlState = object({
  id, value: scalar, rate: { type: 'number' }, fraction: { type: 'number', minimum: 0, maximum: 1 },
  timing: { oneOf: [{ type: 'null' }, object({
    pressable: id, ...contactTiming, actionMs: time, firstChangedFrameMs: nullableTime,
  }, ['pressable', 'contactMs', 'activationMs', 'actionMs', 'firstChangedFrameMs'])] },
}, ['id', 'value', 'rate', 'fraction', 'timing']);
const batchResult = object({
  completed: { type: 'integer', minimum: 0 }, actionMs: time,
  error: object({ index: { type: 'integer', minimum: 0 }, message: { type: 'string' } }, ['index', 'message']),
}, ['completed', 'actionMs']);
export const behaviorLiveOperations = {
  ...stateLiveOperations,
  inspectTimer: operation('timer.inspect', 'Read a viewer timer’s countdown and expiration count. Scope defaults to saved.',
    object({ id, scope: timerScope }, ['id']),
    object({
      id, scope: timerScope, running: boolean, remaining: nullableTime,
      expirations: { type: 'integer', minimum: 0 }, lastExpiredAt: nullableTime,
    }, ['id', 'scope', 'running', 'remaining', 'expirations', 'lastExpiredAt'])),
  inspectControl: operation('control.inspect', 'Read the live bounded value, signed input rate and timing in viewer milliseconds.', byId, controlState),
  setControl: operation('control.setValue', 'Set the temporary shared playhead in control units, clamped to bounds.',
    object({ id, value: scalar }, ['id', 'value']), controlState),
  batch: operation('action.executeBatch', 'Run ordered temporary actions together. Stop at the first failure.',
    object({ actions: { ...list(actionSchema, 32), minItems: 1 } }, ['actions']), batchResult),
  invoke: operation('trigger.invoke', 'Fire an enabled trigger in the viewer, subject to one-shot and cooldown rules.', byId, runtime),
  rearm: operation('trigger.rearm', 'Clear runtime consumption and cooldown.', byId, runtime),
  inspect: operation('trigger.inspect', 'Inspect runtime overlap, consumption, enablement and last action outcomes.', byId, runtime),
  inspectPressable: operation('pressable.inspect', 'Read the viewer’s transient contact and depression state.', byId,
    object({ id, timing: object(contactTiming, ['contactMs', 'activationMs']), enabled: boolean, contact: boolean, activated: boolean, depression: { type: 'number', minimum: 0 },
      lastCancellation: { enum: [null, 'trackingLost', 'admin', 'disabled', 'edited', 'repositioned'] } },
    ['id', 'enabled', 'contact', 'activated', 'depression', 'lastCancellation'])),
  execute: operation('action.execute', 'Execute one temporary action in the viewer.', actionSchema, runtime),
};
