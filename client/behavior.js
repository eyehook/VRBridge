import { resolvePosition } from './position.js';
import { evaluateCondition, leaves, usesDeltaTime, validateFlow } from './conditions.js';
import { createSpatialQueries } from './spatial-query.js';
import { createRandomAction, validateRandomAction } from './random-expression.js';
import { createSpatialTargets, createSpatialTest, volumeOutline } from './detection.js';
import { createMotions } from './motion.js';
import { actionSchema, contactValue, needsContact, behaviorLiveOperations, isTimerAction, spatialTargets, usesContactPosition, usesMatchedTarget } from './behavior-schema.js';
import { OperationError, wasEdited } from './operations.js';
import { createSceneStateStore, isStateAction } from './scene-state.js';
import { createTimers } from './timers.js';

const pressableEvents = ['cancel', 'release', 'contact', 'press'];
const buttons = ['trigger', 'grip', 'touchpad', 'thumbstick', 'primary', 'secondary'];
const unknown = id => new OperationError('OBJECT_NOT_FOUND', `No runtime target has ID ${id}.`);

function randomActions(actions) {
  return actions.map(action => action.type === 'flow.if'
    ? { then: randomActions(action.then), else: randomActions(action.else ?? []) }
    : createRandomAction(action, isStateAction(action.type)));
}

function inspectRandom(streams, root, prefix = '') {
  return streams.flatMap((stream, i) => {
    const index = root ?? i;
    const path = prefix ? prefix + i : '';
    if (stream?.then) return ['then', 'else'].flatMap(key =>
      inspectRandom(stream[key], index, path + '/' + key + '/'));
    return stream?.inspect().map(sample => ({ index, ...sample, path: path + sample.path })) ?? [];
  });
}

export function createBehaviorRuntime(scene, resolve, apply, now = () => performance.now() / 1000) {
  const motions = createMotions(resolve);
  const overlap = createSpatialTest();
  const queries = createSpatialQueries(resolve, overlap);
  let triggers = new Map();
  let volumes = new Map();
  const pending = [];
  const pendingPressable = Object.fromEntries(pressableEvents.map(event => [event, []]));
  const state = createSceneStateStore();
  const timers = createTimers(now);
  const timerTriggers = new Map();
  const thresholdTriggers = [];
  const updateTriggers = [];
  let thresholdsDirty = false;
  const resetThreshold = trigger => {
    const { source } = trigger.definition;
    if (source.type === 'stateThreshold') trigger.thresholdValue = state.read(source.key);
  };

  function resetOverlap(trigger) {
    trigger.overlap = null;
    trigger.spatial?.reset();
  }

  function sync(definitions = {}, reset = false, edited = {}) {
    state.sync(definitions.state, reset);
    if (reset) thresholdsDirty = false;
    timers.sync(definitions.timer, reset, edited.timer);
    const nextVolumes = new Map();
    for (const { id, definition } of definitions.volume ?? []) {
      const previous = volumes.get(id);
      const signature = JSON.stringify(definition);
      if (!reset && !wasEdited(edited.volume, id) && previous?.signature === signature) nextVolumes.set(id, previous);
      else {
        const outline = definition.debug ? volumeOutline(definition.shape) : null;
        if (outline) scene.add(outline);
        nextVolumes.set(id, { definition, signature, outline });
      }
    }
    for (const [id, volume] of volumes) {
      if (!volume.outline || nextVolumes.get(id) === volume) continue;
      volume.outline.removeFromParent();
      volume.outline.geometry.dispose();
      volume.outline.material.dispose();
    }
    const priorVolumes = volumes;
    volumes = nextVolumes;
    queries.sync(volumes);

    const nextTriggers = new Map();
    for (const { id, definition } of definitions.trigger ?? []) {
      const previous = triggers.get(id);
      const signature = JSON.stringify(definition);
      const volume = definition.source.volume;
      if (!reset && !wasEdited(edited.trigger, id) && previous?.signature === signature) {
        if (priorVolumes.get(volume) !== volumes.get(volume)) resetOverlap(previous);
        nextTriggers.set(id, previous);
      } else {
        const trigger = { id, definition, signature, random: randomActions(definition.actions), enabled: definition.enabled ?? true,
          consumed: !reset && previous?.consumed ? true : false, overlap: null,
          spatial: definition.source.type === 'spatial' ? createSpatialTargets(spatialTargets(definition.source)) : null,
          nextTime: reset ? 0 : previous?.nextTime ?? 0, last: reset ? null : previous?.last ?? null };
        if (definition.source.type === 'update') {
          trigger.update = { evaluations: 0, executions: 0, clampedUpdates: 0, lastDeltaTime: null };
          // State-only updates need no extra transform pass across the whole scene.
          trigger.refreshScene = leaves(definition.actions).some(a => !isStateAction(a.type));
        }
        resetThreshold(trigger);
        nextTriggers.set(id, trigger);
      }
    }
    triggers = nextTriggers;
    motions.sync(definitions.motion, triggers, reset, edited.motion);
    timerTriggers.clear();
    thresholdTriggers.length = 0;
    updateTriggers.length = 0;
    for (const trigger of triggers.values()) {
      const { source } = trigger.definition;
      if (source.type === 'update') updateTriggers.push(trigger);
      if (source.type === 'stateThreshold') thresholdTriggers.push(trigger);
      if (source.type !== 'timer') continue;
      const key = timers.sourceKey(source);
      if (!timerTriggers.has(key)) timerTriggers.set(key, []);
      timerTriggers.get(key).push(trigger);
    }
  }

  function get(id) {
    const trigger = triggers.get(id);
    if (!trigger) throw unknown(id);
    return trigger;
  }

  function execute(action, batchTime, time, match, deltaTime) {
    if (action.type.startsWith('motion.')) return motions.execute(action, match);
    if (isStateAction(action.type)) {
      state.execute(action.operand?.ref === 'normalizedContact'
        ? { ...action, operand: { literal: contactValue(action.operand, match) } }
        : action, deltaTime);
      thresholdsDirty = thresholdTriggers.length > 0;
      return;
    }
    if (isTimerAction(action.type)) {
      timers.execute(action, time);
      return;
    }
    if (action.type === 'trigger.setEnabled') {
      const trigger = get(action.target);
      if (trigger.enabled !== action.value) {
        trigger.enabled = action.value;
        trigger.previousFrame = undefined;
        resetOverlap(trigger);
        resetThreshold(trigger);
      }
      return;
    }
    const field = action.type === 'navigation.goTo' ? 'destination' : 'position';
    const expression = action[field];
    if (expression && action.type !== 'player.detach') {
      const point = resolvePosition(expression, resolve, match, field);
      if (point !== expression) action = { ...action, [field]: point };
    }
    return apply(action, batchTime);
  }

  function executeBatch(actions, match, streams, deltaTime) {
    const last = { completed: 0, remaining: 0, actionMs: performance.now() };
    const time = now();
    let currentPath;
    function step(definition, stream, index, path) {
      currentPath = path;
      if (definition.type === 'flow.if') {
        const result = evaluateCondition(definition.condition, state.read, deltaTime);
        const selected = result ? 'then' : definition.else ? 'else' : 'none';
        (last.branches ??= []).push({ path, result, selected });
        definition[selected]?.forEach((child, i) => step(child, stream[selected][i], index, path + '/' + selected + '/' + i));
        return;
      }
      const action = stream?.resolve() ?? definition;
      const resolved = usesMatchedTarget(action) ? { ...action, target: match.anchor.id } : action;
      const result = execute(resolved, last.actionMs, time, match, deltaTime);
      if (resolved.type === 'particles.burst') (last.bursts ??= []).push({ index, ...(path && { path }), target: resolved.target, ...result });
    }
    for (const [index, definition] of actions.entries()) {
      try {
        step(definition, streams[index], index, definition.type === 'flow.if' ? '/actions/' + index : undefined);
        last.completed++;
      } catch (error) {
        last.error = { index, ...(currentPath && { path: currentPath }), code: error instanceof OperationError ? error.code : 'EXECUTION_FAILED', message: error.message };
        last.remaining = actions.length - index - 1;
        break;
      }
    }
    return last;
  }

  function fire(trigger, time, match, deltaTime) {
    if (!trigger.enabled || trigger.consumed || time < trigger.nextTime) return { fired: false };
    if (trigger.definition.condition) {
      const result = evaluateCondition(trigger.definition.condition, state.read, deltaTime);
      trigger.lastCondition = { result, actionMs: performance.now() };
      if (!result) return { fired: false };
    }
    trigger.nextTime = time + (trigger.definition.cooldown ?? 0);
    trigger.consumed = trigger.definition.once ?? false;
    const last = { fired: true, ...executeBatch(trigger.definition.actions, match, trigger.random, deltaTime) };
    if (deltaTime !== undefined) last.deltaTime = deltaTime;
    if (match) last.match = match;
    trigger.last = last;
    return last;
  }

  function fireTimer(key, time, deltaTime) {
    let fired = false;
    for (const trigger of timerTriggers.get(key) ?? []) {
      if (fire(trigger, time, undefined, deltaTime).fired) fired = true;
    }
    return fired;
  }

  function firePending(time) {
    let fired = false;
    for (const { trigger, match } of pending) if (fire(trigger, time, match).fired) fired = true;
    pending.length = 0;
    return fired;
  }

  function evaluateUpdates(time, frameTime) {
    let refresh = false;
    for (const trigger of updateTriggers) {
      if (!trigger.enabled || trigger.consumed) continue;
      const previous = trigger.previousFrame;
      trigger.previousFrame = frameTime;
      if (previous === undefined || frameTime <= previous || time < trigger.nextTime) continue;
      const elapsed = frameTime - previous;
      const delta = Math.min(elapsed, 0.1);
      const stats = trigger.update;
      stats.evaluations++;
      stats.lastDeltaTime = delta;
      if (elapsed > delta) stats.clampedUpdates++;
      if (fire(trigger, time, undefined, delta).fired) {
        stats.executions++;
        if (trigger.refreshScene) refresh = true;
      }
    }
    return refresh;
  }

  function evaluateThresholds(time) {
    if (!thresholdsDirty) return false;
    thresholdsDirty = false;
    for (const trigger of thresholdTriggers) {
      if (!trigger.enabled || trigger.consumed) continue;
      const { key, threshold, direction } = trigger.definition.source;
      const previous = trigger.thresholdValue;
      const value = state.read(key);
      trigger.thresholdValue = value;
      const crossing = previous < threshold && value >= threshold ? 'rising'
        : previous > threshold && value <= threshold ? 'falling' : null;
      if (crossing && (direction === 'either' || direction === crossing)) {
        pending.push({ trigger, match: { key, threshold, direction: crossing, previous, value } });
      }
    }
    return firePending(time);
  }

  function evaluate(events, spatial, pressables, animationCompleted, frameTime, transitions = []) {
    const time = now();
    const controllerCasts = events.length ? new Map() : null;
    if (spatial) timers.collect(time);
    for (const trigger of triggers.values()) {
      if (!trigger.enabled || trigger.consumed) continue;
      const { source } = trigger.definition;
      if (source.type === 'controller' && events.some(event =>
        event.hand === source.hand && event.event === source.event && buttons[event.button] === source.button)) {
        if (source.intersection) {
          if (time < trigger.nextTime) continue;
          try {
            const position = resolvePosition(source.intersection, resolve, null, 'intersection', source.hand);
            trigger.lastIntersection = { position };
            pending.push({ trigger, match: trigger.lastIntersection });
          } catch (error) {
            if (!(error instanceof OperationError)) throw error;
            trigger.lastIntersection = { code: error.code };
          }
        } else if (!source.cast) pending.push({ trigger });
        else if (time >= trigger.nextTime) {
          const { from, to, set, volume } = source.cast;
          const key = JSON.stringify([from, to, set]);
          if (!controllerCasts.has(key)) controllerCasts.set(key, queries.castBetween({ from, to, set }));
          const cast = controllerCasts.get(key);
          trigger.lastCast = cast;
          if (cast?.hit?.id === volume && cast.unavailable.length === 0) pending.push({ trigger, match: cast.hit });
        }
      }
      if (source.type === 'thumbstick' && events.some(event =>
        event.hand === source.hand && event.event === source.event && event.direction === source.direction)) {
        pending.push({ trigger });
      }
      if (source.type === 'pressable' && pressables?.hasEvent(source.pressable, source.event)) {
        pendingPressable[source.event].push(trigger);
      }
      if (source.type === 'animation' && animationCompleted?.(source.animation)) pending.push({ trigger });
      if (spatial && source.type === 'lineOfSight') {
        const clear = queries.sight(source);
        if (clear !== null && trigger.overlap !== null && clear !== trigger.overlap &&
            source.event === (clear ? 'clear' : 'blocked')) pending.push({ trigger });
        trigger.overlap = clear;
      }
      if (!spatial || source.type !== 'spatial') continue;
      const volume = volumes.get(source.volume);
      const frame = volume && resolve(volume.definition.anchor);
      trigger.overlap = trigger.spatial.sample(volume?.definition.shape, frame, resolve, overlap, (row, next) => {
        if (source.event === (next ? 'enter' : 'exit')) {
          pending.push({ trigger, match: { index: row.index, anchor: row.target.anchor, event: source.event } });
        }
      });
    }
    let fired = firePending(time);
    if (!spatial) return fired;
    for (const event of pressableEvents) {
      const batch = pendingPressable[event];
      for (const trigger of batch) if (fire(trigger, time).fired) fired = true;
      batch.length = 0;
    }
    if (timers.expire(time, fireTimer)) fired = true;
    for (const { id, match } of transitions) {
      for (const trigger of triggers.values()) {
        const { source } = trigger.definition;
        if (source.type === 'navigation' && source.navigation === id && source.event === match.event &&
          fire(trigger, time, match).fired) fired = true;
      }
    }
    if (evaluateUpdates(time, frameTime ?? time)) fired = true;
    if (evaluateThresholds(time)) fired = true;
    for (const { definition, outline } of volumes.values()) {
      if (!outline) continue;
      const frame = resolve(definition.anchor);
      outline.visible = Boolean(frame);
      if (frame) {
        outline.matrix.copy(frame);
        outline.matrixWorldNeedsUpdate = true;
      }
    }
    return fired;
  }

  function register(registry) {
    const { invoke, rearm, inspect, execute: action } = behaviorLiveOperations;
    motions.register(registry);
    registry.registerDefinition(behaviorLiveOperations.cast, queries.cast);
    registry.registerDefinition(behaviorLiveOperations.spatialQuery, queries.query);
    function run(actions, single = false) {
      validateFlow(actions, undefined, actionSchema, state.read);
      leaves(actions).forEach(validateRandomAction);
      const streams = randomActions(actions);
      const batch = executeBatch(actions, undefined, streams);
      if (single && batch.error) {
        const { code, path, message } = batch.error;
        throw new OperationError(code, path ? `${path}: ${message}` : message);
      }
      const random = inspectRandom(streams);
      const result = single ? { applied: true } : batch;
      if (single && batch.branches) {
        result.branches = batch.branches;
        if (batch.bursts) result.bursts = batch.bursts;
      } else if (single && batch.bursts) {
        const { position, requested, spawned, skipped } = batch.bursts[0];
        result.burst = { position, requested, spawned, skipped };
      }
      return random.length ? { ...result, random } : result;
    }
    registry.registerDefinition(behaviorLiveOperations.batch, ({ actions }) => run(actions));
    registry.registerDefinition(action, definition => run([definition], true));
    registry.registerDefinition(behaviorLiveOperations.inspectState, state.inspect);
    registry.registerDefinition(behaviorLiveOperations.inspectAllState, state.inspectAll);
    registry.registerDefinition(behaviorLiveOperations.inspectTimer, timers.inspect);
    registry.registerDefinition(invoke, ({ id }) => {
      const trigger = get(id);
      if (trigger.definition.source.type === 'navigation' || trigger.update || usesDeltaTime(trigger.definition.actions, trigger.definition.condition)) {
        throw new OperationError('INVALID_PARAMETERS', 'This trigger requires a viewer frame or timer expiration.');
      }
      if (trigger.definition.source.intersection || trigger.definition.source.cast || leaves(trigger.definition.actions).some(action => usesMatchedTarget(action) || needsContact(action) || usesContactPosition(action))) {
        throw new OperationError('INVALID_PARAMETERS', 'This trigger requires an evaluated spatial, cast, or collision match.');
      }
      return fire(trigger, now());
    });
    registry.registerDefinition(rearm, ({ id }) => {
      const trigger = get(id);
      trigger.consumed = false;
      trigger.previousFrame = undefined;
      trigger.nextTime = 0;
      resetOverlap(trigger);
      resetThreshold(trigger);
      return { id, consumed: false };
    });
    registry.registerDefinition(inspect, ({ id }) => {
      const { definition, update, lastCondition, enabled, consumed, overlap, last, lastCast, lastIntersection, nextTime, random: streams } = get(id);
      const random = inspectRandom(streams);
      return { id, enabled, consumed, overlap, last, cooldownRemaining: Math.max(0, nextTime - now()),
        ...(update && { update: { ...update } }),
        ...(definition.condition && { lastCondition: lastCondition ?? null }),
        ...(lastIntersection && { lastIntersection }), ...(lastCast !== undefined ? { lastCast } : {}), ...(random.length ? { random } : {}) };
    });
  }

  return { sync, evaluate, register, motions: motions.owners,
    advanceMotions: dt => motions.advance(dt, now(), fire) };
}
