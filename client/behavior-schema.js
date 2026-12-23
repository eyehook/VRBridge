import { modelActions, inspectPoseOperation } from './model-control-schema.js';
import { navActions, navLive, navMatch, navSource, mapSchema, agentSchema, mapOperations } from './nav-schema.js';
import { conditionSchema, flowSchema } from './conditions.js';
import { burstCount, burstResult } from './particle-schema.js';
import { randomNumber } from './random-expression.js';
import { stateActions, stateOwner, stateKey, stateLiveOperations, actionOwner, scalarMap, stateValue } from './scene-state.js';
import { object } from './operations.js';
import { pathMotion, thumbstickAxis, stickDirections, tuple, worldPath, worldPosition } from './api-schema.js';
import { anchor, segment, castFilter, intersection, positionExpression } from './position-schema.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const boolean = { type: 'boolean' };
const spawnScale = { type: 'number', exclusiveMinimum: 0, maximum: 1000, description: 'Positive uniform group scale up to api.capacity maxScale.' };
const positive = { type: 'number', minimum: 0.001, maximum: 1000 };
const time = { type: 'number', minimum: 0 };
const tagged = (key, value, fields = {}, optional = []) =>
  object({ [key]: { enum: [value] }, ...fields }, [key, ...Object.keys(fields).filter(field => !optional.includes(field))]);
const choices = (...schemas) => ({ oneOf: schemas });
const list = (items, maxItems = 256) => ({ type: 'array', items, maxItems });
const unitWeight = { type: 'number', minimum: 0, maximum: 1 };
const fadeDuration = { type: 'number', minimum: 0, maximum: 86400 };
const actionTargets = { type: 'array', minItems: 1, maxItems: 128, items: id };
const timerScope = { enum: ['saved', 'temporary'] };
const timerSchedule = {
  delay: { type: 'number', minimum: 0, maximum: 86400 },
  interval: { type: 'number', minimum: 0.05, maximum: 86400 },
};
const target = object({ anchor, dimensions: tuple(3, positive), offset: tuple(3) }, ['anchor']);
const queryShape = choices(
  tagged('type', 'sphere', { radius: positive }),
  tagged('type', 'box', { dimensions: tuple(3, positive) }),
);
const cone = tagged('type', 'cone', { length: positive, halfAngle: { type: 'number', minimum: 0.001, maximum: 89.9 } });
const spatialFields = { event: { enum: ['enter', 'exit'] }, volume: id };
const collisionTarget = choices(
  object({ anchor, dimensions: tuple(3, positive), offset: tuple(3) }, ['anchor', 'dimensions']),
  object({ anchor, radius: positive, offset: tuple(3) }, ['anchor', 'radius']),
);
const velocity = tuple(3, { type: 'number', minimum: -1000, maximum: 1000 });
const motion = object({ name: id, target: id, radius: positive, velocity }, ['target', 'radius']);
const exclusions = list(id, 256);
const position = positionExpression();
const contactPosition = tagged('ref', 'contactPosition');
const groupBits = { type: 'integer', minimum: 0, maximum: 65535 };
const physicsSegment = { from: segment.from, to: segment.to, exclude: exclusions, mask: groupBits, sensors: boolean };
const source = choices(
  tagged('type', 'lineOfSight', { ...physicsSegment, geometry: { enum: ['physics'] },
    event: { enum: ['clear', 'blocked'] } }, ['exclude', 'mask', 'sensors']),
  tagged('type', 'lineOfSight', { ...segment, exclude: exclusions,
    event: { enum: ['clear', 'blocked'] } }, ['exclude']),
  tagged('type', 'collision', { motion: id, targets: { ...list(collisionTarget, 1024), minItems: 1 } }),
  tagged('type', 'spatial', { ...spatialFields, targets: { ...list(target, 1024), minItems: 1 } }),
  tagged('type', 'controller', {
    hand: { enum: ['left', 'right'] }, event: { enum: ['press', 'release'] },
    button: { enum: ['trigger', 'grip', 'touchpad', 'thumbstick', 'primary', 'secondary'] },
    cast: castFilter, intersection,
  }, ['cast', 'intersection']),
  tagged('type', 'thumbstick', {
    hand: { enum: ['left', 'right'] }, direction: { enum: stickDirections }, event: { enum: ['enter', 'exit'] },
  }),
  navSource,
  tagged('type', 'physics', { physics: id, event: { enum: ['start', 'end'] } }),
  tagged('type', 'pressable', { pressable: id, event: { enum: ['contact', 'press', 'release', 'cancel'] } }),
  tagged('type', 'timer', { timer: id, scope: timerScope }, ['scope']),
  tagged('type', 'animation', { animation: id, event: { enum: ['complete'] } }),
  tagged('type', 'stateThreshold', {
    owner: stateOwner, key: stateKey, threshold: { type: 'number' }, direction: { enum: ['rising', 'falling', 'either'] },
  }, ['owner']),
  { ...tagged('type', 'update'), description: 'Once per viewer frame after timers and before thresholds. deltaTime is capped at 0.1 seconds.' },
  tagged('type', 'manual'),
);

export const isPlayerAction = type => type.startsWith('player.');
export const isTimerAction = type => type.startsWith('timer.');
export const targetsSavedTimer = ({ type, scope }) =>
  (type === 'timer.start' || type === 'timer.stop') && scope !== 'temporary';

const factor = { type: 'number', minimum: -1000, maximum: 1000 };
const contactMap = bounds => tagged('ref', 'normalizedContact', {
  axis: { enum: ['x', 'y', 'z'] }, range: tuple(2, bounds),
});
const mappedNumber = contactMap({ type: 'number', minimum: -1e9, maximum: 1e9 });
export function contactValue(mapping, match) {
  const [low, high] = mapping.range;
  const coordinate = match.normalizedContact['xyz'.indexOf(mapping.axis)];
  return low + (high - low) * ((coordinate + 1) / 2);
}

const soundFields = { soundId: id, anchor, volume: { type: 'number', minimum: 0, maximum: 1 }, channel: id };
function positionActions(event) {
  const field = schema => event ? choices(...schema.oneOf, contactPosition) : schema;
  const point = field(position);
  const teleport = field(positionExpression({ ...worldPosition, items: randomNumber(worldPosition.items) }));
  return [
    tagged('type', 'assembly.spawn', { target: id, position: point, rotation: tuple(4), scale: spawnScale }, ['rotation', 'scale']),
    tagged('type', 'spawn.despawn', { target: event ? tagged('ref', 'self') : tagged('ref', 'spawn', { id }) }),
    tagged('type', 'particles.burst', { target: id, count: burstCount, position: point,
      ...(event && { direction: tagged('ref', 'contactNormal') }) }, event ? ['direction'] : []),
    tagged('type', 'navigation.goTo', { target: id, position: point }),
    tagged('type', 'entity.teleport', { target: id, position: point }),
    tagged('type', 'entity.setPosition', { target: id, position: point }),
    tagged('type', 'entity.setSegment', {
      target: id, fromController: { enum: ['leftController', 'rightController'] }, position: point,
    }),
    tagged('type', 'player.detach', { position: point }, ['position']),
    { ...tagged('type', 'player.teleport', { position: teleport }),
      description: 'Set the player rig origin to a world position in meters. Ends an active ride.' },
  ];
}

const vector = tuple(3, { type: 'number', minimum: -100000, maximum: 100000 });
export const isPhysicsTransition = type => type === 'physics.release' || type === 'physics.restore';
const commonActions = [
  ...modelActions,
  ...['release', 'restore'].map(key => tagged('type', 'physics.' + key, { targets: actionTargets })),
  ...['applyImpulse', 'applyForce', 'setVelocity', 'setAngularVelocity'].map(key =>
    tagged('type', 'physics.' + key, { target: id, vector })),
  ...['reset', 'sleep', 'wake'].map(key => tagged('type', 'physics.' + key, { target: id })),
  tagged('type', 'physics.teleport', { target: id, position: vector, rotation: tuple(4) }, ['rotation']),
  flowSchema,
  tagged('type', 'sound.play', { ...soundFields, loop: { enum: [false] } }, ['anchor', 'volume', 'channel', 'loop']),
  tagged('type', 'sound.play', { ...soundFields, loop: { enum: [true] } }, ['anchor', 'volume']),
  tagged('type', 'sound.stop', { channel: id }),
  tagged('type', 'entity.resetPosition', { target: id }),
  ...navActions,
  ...stateActions,
  tagged('type', 'motion.setVelocity', { target: id, velocity: { ...velocity, items: randomNumber(velocity.items) } }),
  tagged('type', 'motion.scaleVelocity', { target: id, factor: randomNumber(factor) }),
  ...['motion.stop', 'motion.reset'].map(type => tagged('type', type, { target: id })),
  tagged('type', 'player.attach', {
    targetId: id, localTransform: object({ position: worldPosition, rotation: tuple(4) }),
    suspendWithPlayer: object({ animationId: id }, ['animationId']),
  }, ['localTransform', 'suspendWithPlayer']),
  { ...tagged('type', 'player.followPath', { pathId: id, motion: pathMotion }),
    description: 'Ride a saved world path once with an independent motion profile.' },
  { ...tagged('type', 'player.followPath', { path: worldPath, motion: pathMotion }),
    description: 'Move the player rig through an inline world path once using the given motion profile.' },
  { ...tagged('type', 'player.stop'),
    description: 'End an active ride at the current position.' },
  ...['volume.enable', 'volume.disable'].map(type => tagged('type', type, { target: id })),
  ...['animation.play', 'animation.pause', 'animation.resume', 'animation.stop', 'particles.play', 'particles.pause',
    'particles.resume', 'particles.reset'].map(type => tagged('type', type, { target: id })),
  tagged('type', 'animation.setWeight', {
    target: id, weight: unitWeight, duration: fadeDuration, targets: actionTargets, play: boolean,
  }, ['duration', 'targets', 'play']),
  tagged('type', 'animation.crossfade', {
    target: id, from: id, duration: fadeDuration, targets: actionTargets, restart: boolean,
  }, ['targets', 'restart']),
  tagged('type', 'animation.seek', { target: id, time: randomNumber(time) }),
  tagged('type', 'timer.create', { target: id, scope: { enum: ['temporary'] }, delay: randomNumber(timerSchedule.delay), interval: randomNumber(timerSchedule.interval) }, ['interval', 'scope']),
  tagged('type', 'timer.start', { target: id, scope: timerScope }, ['scope']),
  tagged('type', 'timer.stop', { target: id, scope: timerScope }, ['scope']),
  tagged('type', 'timer.delete', { target: id, scope: { enum: ['temporary'] } }, ['scope']),
  ...['particles.setEnabled', 'entity.setVisible', 'trigger.setEnabled'].map(type =>
    tagged('type', type, { target: id, value: boolean })),
];
export const actionSchema = choices(...commonActions, ...positionActions(false));

const volumeFields = { anchor, owner: stateOwner, debug: boolean,
  enabled: { ...boolean, description: 'Authored initial detection state. Defaults to true.' },
  properties: scalarMap(stateValue) };
const volume = choices(
  object({ ...volumeFields, shape: queryShape, querySets: list(id, 32) }, ['anchor', 'shape']),
  object({ ...volumeFields, shape: cone }, ['anchor', 'shape']),
);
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
export const usesMatchedTarget = action => action.target?.ref === 'matchedTarget';
export const needsContact = action => ['motion.reflect', 'motion.slide'].includes(action.type) ||
  action.velocity?.ref === 'relativeVelocity' || action.type === 'motion.setDirection' ||
  action.factor?.ref === 'normalizedContact' || action.operand?.ref === 'normalizedContact';
export const usesContactPosition = action => action.position?.ref === 'contactPosition';
export const usesContactNormal = action => action.type === 'particles.burst' && action.direction?.ref === 'contactNormal';
export const matchedTargetIssue = ({ source, actions }) =>
  actions.some(usesContactNormal) && source.type !== 'collision' && !source.cast
    ? 'contactNormal requires a collision or a controller with a cast filter.' :
  actions.some(usesContactPosition) && source.type !== 'collision' && !source.cast && !source.intersection
    ? 'contactPosition requires a collision or a controller with a cast or intersection filter.' :
  actions.some(a => a.type === 'motion.setDirection' &&
    (Math.hypot(...a.direction) < 1e-12 || Math.hypot(...a.axis) < 1e-12)) ? 'Direction and rotation axis must each have length at least 1e-12.' :
  source.type !== 'collision' && actions.some(needsContact) ? 'This action requires a collision source.' :
  actions.some(usesMatchedTarget) &&
  (!['spatial', 'collision'].includes(source.type) || source.targets.some(target => target.anchor.ref !== 'entity'))
    ? 'A matchedTarget action requires a spatial or collision source with managed entity targets.' : null;

export const triggerAction = choices(...commonActions, ...positionActions(true),
  tagged('type', 'motion.setDirection', {
    target: id, direction: tuple(3, factor), axis: tuple(3, factor),
    angleDegrees: contactMap({ type: 'number', minimum: -360, maximum: 360 }),
  }),
  tagged('type', 'motion.scaleVelocity', { target: id, factor: contactMap(factor) }),
  ...['state.set', 'state.add'].map(type => tagged('type', type, { owner: actionOwner, key: stateKey, operand: mappedNumber }, ['owner'])),
  ...['motion.reflect', 'motion.slide'].map(type => tagged('type', type, { target: id })),
  tagged('type', 'motion.setVelocity', { target: id, velocity: tagged('ref', 'relativeVelocity') }),
  tagged('type', 'entity.setVisible', {
    target: tagged('ref', 'matchedTarget'), value: boolean,
  }));
const trigger = object({
  name: id, source, condition: conditionSchema, actions: { ...list(triggerAction, 32), minItems: 1 },
  enabled: boolean, once: boolean, cooldown: time,
}, ['source', 'actions']);
const timer = object({ name: id, ...timerSchedule, autoStart: boolean }, ['delay']);

const scalar = { type: 'number', minimum: -1e9, maximum: 1e9 };
export const playerPositionBinding = object({ atMin: worldPosition, atMax: worldPosition }, ['atMin', 'atMax']);
export function uniqueControlInputs(inputs) {
  return new Set(inputs.map(input => input.thumbstick
    ? `stick:${input.thumbstick.hand}:${input.thumbstick.axis}`
    : `button:${input.pressable}`)).size === inputs.length;
}

const control = object({
  name: id, min: scalar, max: scalar, initial: scalar,
  inputs: { ...list(choices(
    object({ pressable: id, rate: scalar }, ['pressable', 'rate']),
    object({ thumbstick: thumbstickAxis, rate: scalar, deadZone: { type: 'number', minimum: 0, maximum: 0.99 } },
      ['thumbstick', 'rate']),
  ), 32), minItems: 1 },
  tracks: list(id),
  playerPosition: playerPositionBinding,
}, ['min', 'max', 'initial', 'inputs', 'tracks']);

const operation = (name, description, parameters, response) => ({ name, description, parameters, response });
const byId = object({ id }, ['id']);

const collider = choices(...Object.entries({
  box: { size: tuple(3, positive) }, sphere: { radius: positive },
  capsule: { radius: positive, height: positive }, cylinder: { radius: positive, height: positive },
  convex: { vertices: { ...list(vector, 256), minItems: 4 } },
  trimesh: { vertices: { ...list(vector, 4096), minItems: 3 },
    triangles: { ...list(tuple(3, groupBits), 8192), minItems: 1 } },
}).map(([shape, fields]) => tagged('shape', shape, { ...fields, offset: vector, rotation: tuple(4),
  sensor: boolean, friction: { ...time, maximum: 1000 }, restitution: unitWeight, membership: groupBits, filter: groupBits },
  ['offset', 'rotation', 'sensor', 'friction', 'restitution', 'membership', 'filter'])));
const physics = object({ target: id, name: id, body: { enum: ['dynamic', 'fixed', 'kinematic', 'releasable'] },
  colliders: { ...list(collider, 16), minItems: 1 }, mass: positive, gravityScale: { type: 'number', minimum: -1000, maximum: 1000 },
  linearDamping: { ...time, maximum: 1000 }, angularDamping: { ...time, maximum: 1000 }, velocity: vector, angularVelocity: vector,
  ccd: boolean, canSleep: boolean, sleeping: boolean }, ['target', 'body', 'colliders']);
const gravitySettings = object({ gravity: vector }, ['gravity']);
export const behaviorCollections = Object.fromEntries(Object.entries({ physics, gravitySettings, volume, trigger, pressable, control, timer, motion, navMap: mapSchema, navigation: agentSchema }).map(([kind, definition]) => {
  const saved = object({ id, definition }, ['id', 'definition']);
  return [kind, {
    saved, list: list(saved),
    operations: {
      create: operation(`${kind}.create`, `Create a saved ${kind} definition.`, definition, saved),
      replace: operation(`${kind}.replace`, `Replace a saved ${kind} definition.`, object({ id, definition }, ['id', 'definition']), saved),
      get: operation(`${kind}.get`, `Read a saved ${kind} definition.`, byId, saved),
      list: operation(`${kind}.list`, `List saved ${kind} definitions in creation order.`, object(), list(saved)),
      delete: operation(`${kind}.delete`, `Delete a saved ${kind} definition.`, byId, byId),
    },
  }];
}));
behaviorCollections.navMap.list.maxItems = 8;
behaviorCollections.navMap.operations = mapOperations;
behaviorCollections.navigation.list.maxItems = 64;
behaviorCollections.gravitySettings.list.maxItems = 1;
behaviorCollections.gravitySettings.operations = {
  get: operation('physics.getSettings', 'Read saved world gravity.', object(), gravitySettings),
  set: operation('physics.setSettings', 'Save world gravity in meters per second squared.', gravitySettings, gravitySettings),
};
const collisionMatch = object({
  index: { type: 'integer', minimum: 0 }, anchor, event: { enum: ['collision'] },
  normalizedContact: tuple(3, { type: 'number', minimum: -1, maximum: 1 }),
  timeOfImpact: time, position: tuple(3), normal: tuple(3), relativeVelocity: tuple(3),
}, ['index', 'anchor', 'event', 'timeOfImpact', 'normalizedContact', 'position', 'normal', 'relativeVelocity']);
const contact = object({ ...collisionMatch.properties, trigger: id }, [...collisionMatch.required, 'trigger']);
const motionState = object({
  id, source: { enum: ['runtime'] }, available: boolean, offset: tuple(3), velocity: tuple(3),
  limitedSteps: { type: 'integer', minimum: 0 }, last: choices(contact, { type: 'null' }),
}, ['id', 'source', 'available', 'offset', 'velocity', 'limitedSteps', 'last']);
const nullableTime = { oneOf: [time, { type: 'null' }] };
const contactTiming = { contactMs: time, activationMs: nullableTime };
const controlState = object({
  id, value: scalar, rate: { type: 'number' }, fraction: { type: 'number', minimum: 0, maximum: 1 },
  timing: { oneOf: [{ type: 'null' }, object({
    pressable: id, ...contactTiming, actionMs: time, firstChangedFrameMs: nullableTime,
  }, ['pressable', 'contactMs', 'activationMs', 'actionMs', 'firstChangedFrameMs'])] },
}, ['id', 'value', 'rate', 'fraction', 'timing']);
const randomSamples = { type: 'array', items: object({
  index: { type: 'integer', minimum: 0 }, path: { type: 'string' },
  seed: { type: 'integer', minimum: 0, maximum: 0xffffffff },
  draws: { type: 'integer', minimum: 0 }, last: choices({ type: 'number' }, { type: 'null' }),
}, ['index', 'path', 'seed', 'draws', 'last']) };
const branches = list(object({ path: id, result: boolean, selected: { enum: ['then', 'else', 'none'] } },
  ['path', 'result', 'selected']), 32);
const batchResult = object({
  spawns: list(object({ id, index: { type: 'integer', minimum: 0 }, path: id }, ['id', 'index']), 32),
  branches,
  bursts: list(object({ ...burstResult.properties, path: id, index: { type: 'integer', minimum: 0 }, target: id },
    [...burstResult.required, 'index', 'target']), 32),
  random: randomSamples,
  completed: { type: 'integer', minimum: 0 }, actionMs: time,
  remaining: { type: 'integer', minimum: 0 },
  error: object({ path: id, index: { type: 'integer', minimum: 0 }, code: id, message: { type: 'string' } }, ['index', 'code', 'message']),
}, ['completed', 'actionMs', 'remaining']);
const queryResultRows = { type: 'array', items: object({ id, anchor }, ['id', 'anchor']) };
const count = { type: 'integer', minimum: 0 };
const castHit = object({ id, anchor, owner: stateOwner, properties: scalarMap(stateValue), position: tuple(3), normal: tuple(3), distance: time }, ['id', 'anchor', 'position', 'distance']);
const castResult = object({
  source: { enum: ['runtime'] }, members: count, tested: count, boundsUpdated: count, unavailable: queryResultRows,
  hit: choices({ type: 'null' }, castHit),
}, ['source', 'members', 'tested', 'boundsUpdated', 'unavailable', 'hit']);
const match = choices(
  castHit,
  object({ position: worldPosition }, ['position']),
  navMatch,
  collisionMatch,
  object({ index: { type: 'integer', minimum: 0 }, anchor, event: { enum: ['enter', 'exit'] } }, ['index', 'anchor', 'event']),
  object({ owner: stateOwner, key: stateKey, threshold: { type: 'number' }, direction: { enum: ['rising', 'falling'] }, previous: { type: 'number' }, value: { type: 'number' } },
    ['key', 'threshold', 'direction', 'previous', 'value']),
);
const fired = object({ ...batchResult.properties, deltaTime: time, fired: { enum: [true] }, match }, ['fired', ...batchResult.required]);
const invocation = choices(fired, object({ fired: { enum: [false] } }, ['fired']));
const triggerStatus = object({
  update: object({ evaluations: count, executions: count, clampedUpdates: count, lastDeltaTime: nullableTime },
    ['evaluations', 'executions', 'clampedUpdates', 'lastDeltaTime']),
  lastCondition: choices({ type: 'null' }, object({ result: boolean, actionMs: time }, ['result', 'actionMs'])),
  id, enabled: boolean, consumed: boolean, overlap: choices(boolean, { type: 'null' }),
  lastIntersection: choices(object({ position: worldPosition }, ['position']), object({ code: id }, ['code'])),
  lastCast: choices(castResult, { type: 'null' }),
  lastCastRejection: { enum: [null, 'trackingUnavailable', 'noHit', 'volumeMismatch', 'ownerMissing', 'ownerStateMismatch', 'propertyMismatch'] }, last: choices(fired, { type: 'null' }), cooldownRemaining: time, random: randomSamples,
}, ['id', 'enabled', 'consumed', 'overlap', 'last', 'cooldownRemaining']);
const spawnSummary = { id, assemblyId: id, revision: count, lifecycle: { enum: ['live'] },
  position: tuple(3), rotation: tuple(4), scale: spawnScale };
const summaryKeys = Object.keys(spawnSummary);
const metrics = { hits: count, crossings: count, discarded: count, errors: count };
const historyEntry = object({
  kind: { enum: ['hits', 'crossings', 'discarded', 'errors', 'failed', 'retired'] },
  id, trigger: id, assemblyId: id, revision: count, reason: id, dependency: { type: 'string' },
  code: id, message: { type: 'string' }, volume: id, position: tuple(3), key: stateKey,
  direction: id, value: { type: 'number' },
}, ['kind']);
const registrations = { nodes: count, animations: count, volumes: count, triggers: count, timers: count };
const stats = { source: { enum: ['runtime'] }, active: count, peak: count, created: count, retired: count,
  failed: count, ...metrics, createMs: list(time, 64), retireMs: list(time, 64),
  history: list(historyEntry, 64), registrations: object(registrations, Object.keys(registrations)) };
const physicsHit = object({ physics: id, target: id, collider: count, position: tuple(3), normal: tuple(3), distance: time },
  ['physics', 'target', 'collider', 'position', 'distance']);
const castResponse = object({ source: { enum: ['runtime'] }, hit: choices(physicsHit, { type: 'null' }) }, ['source', 'hit']);
const sweepShape = choices(...queryShape.oneOf, tagged('type', 'capsule', { radius: positive, height: positive }));
export const behaviorLiveOperations = {
  inspectPose: inspectPoseOperation,
  ...navLive,
  spawnStats: operation('spawn.stats', 'Read viewer lifecycle totals, registration counts and up to 64 recent events.',
    object({}), object(stats, Object.keys(stats))),
  spawnList: operation('spawn.list', 'List live copies in creation order. Pass next as after.',
    object({ assemblyId: id, after: id, limit: { type: 'integer', minimum: 1, maximum: 32 } }),
    object({ items: list(object(spawnSummary, summaryKeys), 32), next: id }, ['items'])),
  spawnInspect: operation('spawn.inspect', 'Read live placement and owned fields, optionally including component IDs.',
    object({ id, components: boolean }, ['id']), object({ ...spawnSummary, metrics: object({ ...metrics, lastError: batchResult.properties.error }, Object.keys(metrics)), components: { type: 'object' },
      state: list(object({ owner: id, key: stateKey, value: stateValue }, ['owner', 'key', 'value']), 1024) }, [...summaryKeys, 'state', 'metrics'])),
  inspectVolume: operation('volume.inspect', 'Inspect live detection state and its authored startup value.', byId,
    object({ id, source: { enum: ['runtime'] }, enabled: boolean, authoredEnabled: boolean },
      ['id', 'source', 'enabled', 'authoredEnabled'])),
  inspectAnimation: operation('animation.inspect', 'Inspect viewer playback, route segment and current channel weights.',
    object({ id }, ['id']), object({
      source: { enum: ['runtime'] }, id, sampledAt: time, time, status: { enum: ['playing', 'paused', 'completed'] },
      route: object({ segment: count, distance: time, stationary: boolean }, ['segment', 'distance', 'stationary']),
      channels: list(object({
        id, targetId: id, property: id, time, weight: unitWeight, phase: time, stopWeight: unitWeight,
        blend: object({ from: unitWeight, to: unitWeight, progress: unitWeight }, ['from', 'to', 'progress']),
      }, ['id', 'targetId', 'property', 'time', 'weight'])),
    }, ['source', 'id', 'sampledAt', 'time', 'status', 'channels'])),

  inspectSound: operation('sound.inspect', 'Inspect viewer audio readiness, preloaded assets, active voices and the last audio error.',
    object(), object({
      source: { enum: ['runtime'] }, state: id, ready: boolean, activeCount: count, limit: count,
      assets: list(object({ soundId: id, status: { enum: ['loaded', 'unavailable'] }, reason: { type: 'string' } }, ['soundId', 'status'])),
      active: list(object({ ...soundFields, loop: boolean, muted: boolean }, ['soundId', 'volume', 'loop', 'muted'])),
      lastError: choices({ type: 'null' }, object({ code: id, message: { type: 'string' }, soundId: id }, ['code', 'message'])),
    }, ['source', 'state', 'ready', 'activeCount', 'limit', 'assets', 'active', 'lastError'])),
  inspectAttachment: operation('player.inspectAttachment', 'Inspect the live rider binding and optional drive track.',
    object(), object({
      source: { enum: ['runtime'] }, attached: boolean, targetId: id, animationId: id,
      suspended: boolean, suspensionReason: choices(id, { type: 'null' }), releaseReason: id,
      distance: time, speed: time, rollDegrees: { type: 'number' }, position: tuple(3), rotation: tuple(4),
      playback: { enum: ['playing', 'paused', 'completed'] },
    }, ['source', 'attached', 'suspended', 'suspensionReason'])),
  inspectLocomotion: operation('player.inspectLocomotion', 'Inspect immersive walking support and the last rejected step.',
    object(), choices(
      object({ source: { enum: ['runtime'] }, available: { enum: [false] }, reason: { enum: ['trackingUnavailable'] } },
        ['source', 'available', 'reason']),
      object({
        source: { enum: ['runtime'] }, available: { enum: [true] },
        support: { enum: ['entity', 'terrain', 'floor', 'unsupported', 'placed'] },
        entityId: id, footY: { type: 'number' }, displayY: { type: 'number' },
        slopeDegrees: choices({ type: 'number', minimum: 0, maximum: 90 }, { type: 'null' }),
        candidates: count, lastBlocked: choices({ enum: ['edge', 'steep', 'step', 'wall', 'ceiling'] }, { type: 'null' }),
      }, ['source', 'available', 'support', 'footY', 'displayY', 'slopeDegrees', 'candidates', 'lastBlocked']))),
  cast: operation('spatial.cast', 'Cast a closed world segment against query volumes. Exclude volume IDs. Equal distances use saved order followed by spawn and local order.',
    object({ ...segment, exclude: exclusions }, ['set', 'from', 'to']),
    castResult),
  spatialQuery: operation('spatial.query', 'Find live query volumes overlapping a world-space box or sphere in the viewer.',
    object({ set: id, position, shape: queryShape }, ['set', 'position', 'shape']),
    object({
      source: { enum: ['runtime'] }, matches: queryResultRows, unavailable: queryResultRows,
      indeterminate: queryResultRows, members: count, boundsUpdated: count, tested: count,
    }, ['source', 'matches', 'unavailable', 'indeterminate', 'members', 'boundsUpdated', 'tested'])),
  ...stateLiveOperations,
  raycast: operation('physics.raycast', 'Closest live collider on a world segment.',
    object(physicsSegment, ['from', 'to']), castResponse),
  raycastAll: operation('physics.raycastAll', 'Ordered live collider hits on a world segment.',
    object({ ...physicsSegment, maxHits: { type: 'integer', minimum: 1, maximum: 256 } }, ['from', 'to']),
    object({ source: { enum: ['runtime'] }, hits: list(physicsHit), truncated: boolean }, ['source', 'hits', 'truncated'])),
  shapeCast: operation('physics.shapeCast', 'Sweep a fixed-orientation sphere, box or capsule against live colliders.',
    object({ ...physicsSegment, shape: sweepShape, rotation: tuple(4) }, ['from', 'to', 'shape']), castResponse),
  inspectPhysics: operation('physics.inspect', 'Read simulated world pose and velocities by body ID.', byId,
    object({ id, position: tuple(3), rotation: tuple(4), velocity: tuple(3), angularVelocity: tuple(3), sleeping: boolean, mode: { enum: ['attached', 'released'] } })),
  physicsStats: operation('physics.stats', 'Read viewer physics counts and CPU milliseconds.', object(),
    object({ heapBytes: nullableTime, ...Object.fromEntries('active sleeping bodies colliders stepMs eventMs spawnMs removalMs frameMs droppedSteps steps'.split(' ').map(k => [k, time])) })),
  inspectMotion: operation('motion.inspect', 'Read viewer offset, velocity, last contact and step limits.', byId, motionState),
  inspectTimer: operation('timer.inspect', 'Read a viewer timer’s countdown and expiration count. Scope defaults to saved.',
    object({ id, scope: timerScope }, ['id']),
    object({
      id, scope: timerScope, running: boolean, remaining: nullableTime,
      expirations: { type: 'integer', minimum: 0 }, lastExpiredAt: nullableTime,
    }, ['id', 'scope', 'running', 'remaining', 'expirations', 'lastExpiredAt'])),
  inspectControl: operation('control.inspect', 'Read the live bounded value, signed input rate and timing in viewer milliseconds.', byId, controlState),
  setControl: operation('control.setValue', 'Set the temporary shared playhead in control units, clamped to bounds.',
    object({ id, value: scalar }, ['id', 'value']), controlState),
  execute: operation('action.execute', 'Run 1–32 ordered temporary actions. Check result.error for the first failure even when the request succeeds.',
    object({ actions: { ...list(actionSchema, 32), minItems: 1 } }, ['actions']), batchResult),
  invoke: operation('trigger.invoke', 'Fire an enabled trigger subject to one-shot and cooldown rules. Updates, navigation events, triggers using deltaTime, controller cast or plane filters and actions requiring a matched target or contact cannot be invoked manually.', byId, invocation),
  rearm: operation('trigger.rearm', 'Clear runtime consumption and cooldown.', byId, object({ id, consumed: { enum: [false] } }, ['id', 'consumed'])),
  inspect: operation('trigger.inspect', 'Inspect runtime overlap, consumption, enablement, last action outcomes and random samples.', byId, triggerStatus),
  inspectPressable: operation('pressable.inspect', 'Read the viewer’s transient contact and depression state.', byId,
    object({ id, timing: object(contactTiming, ['contactMs', 'activationMs']), enabled: boolean, contact: boolean, activated: boolean, depression: { type: 'number', minimum: 0 },
      lastCancellation: { enum: [null, 'trackingLost', 'admin', 'disabled', 'edited', 'repositioned'] } },
    ['id', 'enabled', 'contact', 'activated', 'depression', 'lastCancellation'])),
};
