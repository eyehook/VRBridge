import { castRejection, liveHitContext } from './hit-routing.js';
import { resolvePosition } from './position.js';
import { evaluateCondition, leaves, usesDeltaTime, validateFlow } from './conditions.js';
import { createSpatialQueries } from './spatial-query.js';
import { createRandomAction, validateRandomAction } from './random-expression.js';
import { createSpatialTargets, createSpatialTest, volumeOutline } from './detection.js';
import { createMotions } from './motion.js';
import { actionSchema, contactValue, needsContact, behaviorLiveOperations, isTimerAction, usesContactNormal, usesContactPosition, usesMatchedTarget } from './behavior-schema.js';
import { OperationError, wasEdited } from './operations.js';
import { createSceneStateStore, ownerFields, isStateAction } from './scene-state.js';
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

export function createBehaviorRuntime(scene, resolve, apply, now = () => performance.now() / 1000, observe, colliderSight) {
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
  let thresholdTriggers = [];
  let updateTriggers = [];
  let frameNumber = 0, frameSeconds;
  let thresholdsDirty = false;
  const resetThreshold = trigger => {
    const { source } = trigger.definition;
    if (source.type === 'stateThreshold') trigger.thresholdValue = state.read(source.key, source.owner);
  };

  function resetOverlap(trigger) {
    trigger.overlap = null;
    trigger.spatial?.reset();
  }

  function sync(definitions = {}, reset = false, edited = {}) {
    state.sync(definitions.state, reset);
    if (reset) thresholdsDirty = false;
    timers.sync(definitions.timer, reset, edited.timer, frameNumber);
    const nextVolumes = new Map();
    for (const { id, definition } of definitions.volume ?? []) {
      const previous = volumes.get(id);
      const signature = JSON.stringify(definition);
      if (!reset && !wasEdited(edited.volume, id) && previous?.signature === signature) nextVolumes.set(id, previous);
      else {
        const outline = definition.debug ? volumeOutline(definition.shape) : null;
        if (outline) scene.add(outline);
        nextVolumes.set(id, { definition, signature, outline, enabled: definition.enabled ?? true });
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
    for (const { id, definition, spawn } of definitions.trigger ?? []) {
      const previous = triggers.get(id);
      const signature = JSON.stringify([definition, state.generation(definition.source)]);
      const volume = definition.source.volume;
      if (!reset && !wasEdited(edited.trigger, id) && previous?.signature === signature) {
        if (priorVolumes.get(volume) !== volumes.get(volume)) resetOverlap(previous);
        nextTriggers.set(id, previous);
      } else {
        const trigger = { id, definition, spawn, born: spawn ? frameNumber : -1, signature, random: randomActions(definition.actions), enabled: definition.enabled ?? true,
          consumed: !reset && previous?.consumed ? true : false, overlap: null,
          spatial: definition.source.type === 'spatial' ? createSpatialTargets(definition.source.targets) : null,
          nextTime: reset ? 0 : previous?.nextTime ?? 0, last: reset ? null : previous?.last ?? null };
        if (definition.source.type === 'update') {
          if (spawn) trigger.previousFrame = frameSeconds;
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
    thresholdTriggers = [];
    updateTriggers = [];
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

  function getVolume(id) {
    const volume = volumes.get(id);
    if (!volume) throw unknown(id);
    return volume;
  }

  function execute(action, batchTime, time, match, deltaTime, context, spawn) {
    if (action.type === 'volume.enable' || action.type === 'volume.disable') {
      const volume = getVolume(action.target);
      const enabled = action.type === 'volume.enable';
      if (volume.enabled !== enabled) {
        volume.enabled = enabled;
        for (const trigger of triggers.values()) {
          if (trigger.definition.source.type === 'spatial' &&
              trigger.definition.source.volume === action.target) resetOverlap(trigger);
        }
      }
      return;
    }
    if (action.type.startsWith('motion.')) return motions.execute(action, match);
    if (isStateAction(action.type)) {
      if (action.owner?.ref === 'hitOwner') action = { ...action, owner: match.owner };
      state.execute(action.operand?.ref === 'normalizedContact'
        ? { ...action, operand: { literal: contactValue(action.operand, match) } }
        : action, deltaTime, context);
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
    const expression = action.position;
    if (expression) {
      const point = resolvePosition(expression, resolve, { match, field: 'position', cast: queries.cast });
      if (point !== expression) action = { ...action, position: point };
    }
    if (usesContactNormal(action)) {
      if (!match?.normal) throw new OperationError('CONTACT_NORMAL_UNAVAILABLE', 'This event has no sampled surface normal.');
      action = { ...action, direction: match.normal };
    }
    return apply(action, batchTime, spawn);
  }

  function executeBatch(actions, match, streams, deltaTime, trigger) {
    const last = { completed: 0, remaining: 0, actionMs: performance.now() };
    const time = now();
    const context = liveHitContext(state.read, match);
    let currentPath, retired = false;
    function step(definition, stream, index, path) {
      if (retired) return;
      currentPath = path;
      if (definition.type === 'flow.if') {
        const result = evaluateCondition(definition.condition, context, deltaTime);
        const selected = result ? 'then' : definition.else ? 'else' : 'none';
        (last.branches ??= []).push({ path, result, selected });
        definition[selected]?.forEach((child, i) => step(child, stream[selected][i], index, path + '/' + selected + '/' + i));
        return;
      }
      const action = stream?.resolve() ?? definition;
      const resolved = usesMatchedTarget(action) ? { ...action, target: match.anchor.id } : action;
      if (resolved.type === 'spawn.despawn') {
        const id = resolved.target.ref === 'self' ? trigger?.spawn : resolved.target.id;
        if (!id) throw new OperationError('SPAWN_CONTEXT_REQUIRED', 'Self retirement requires a spawned trigger.');
        apply({ type: resolved.type, target: id }, undefined, trigger?.spawn);
        if (trigger?.spawn === id) retired = true;
        return;
      }
      const result = execute(resolved, last.actionMs, time, match, deltaTime, context, trigger?.spawn);
      if (resolved.type === 'assembly.spawn') (last.spawns ??= []).push({ index, ...(path && { path }), id: result });
      if (resolved.type === 'particles.burst') (last.bursts ??= []).push({ index, ...(path && { path }), target: resolved.target, ...result });
    }
    for (const [index, definition] of actions.entries()) {
      try {
        step(definition, streams[index], index, definition.type === 'flow.if' ? '/actions/' + index : undefined);
        last.completed++;
        if (retired) {
          last.remaining = actions.length - index - 1;
          break;
        }
      } catch (error) {
        last.error = { index, ...(currentPath && { path: currentPath }), code: error instanceof OperationError ? error.code : 'EXECUTION_FAILED', message: error.message };
        last.remaining = actions.length - index - 1;
        break;
      }
    }
    return last;
  }

  function fire(trigger, time, match, deltaTime) {
    if (triggers.get(trigger.id) !== trigger ||
        (match?.id && match.position && !volumes.has(match.id))) {
      observe?.('discarded', trigger, match);
      return { fired: false };
    }
    if (trigger.born === frameNumber) return { fired: false };
    if (!trigger.enabled || trigger.consumed || time < trigger.nextTime) return { fired: false };
    if (trigger.definition.condition) {
      const result = evaluateCondition(trigger.definition.condition, liveHitContext(state.read, match), deltaTime);
      trigger.lastCondition = { result, actionMs: performance.now() };
      if (!result) return { fired: false };
    }
    trigger.nextTime = time + (trigger.definition.cooldown ?? 0);
    trigger.consumed = trigger.definition.once ?? false;
    const last = { fired: true, ...executeBatch(trigger.definition.actions, match, trigger.random, deltaTime, trigger) };
    if (deltaTime !== undefined) last.deltaTime = deltaTime;
    if (match) last.match = match;
    if (last.error) observe?.('errors', trigger, last.error);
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
      if (trigger.born === frameNumber || triggers.get(trigger.id) !== trigger || !trigger.enabled || trigger.consumed) continue;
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
      if (trigger.born === frameNumber || triggers.get(trigger.id) !== trigger || !trigger.enabled || trigger.consumed) continue;
      const { key, owner, threshold, direction } = trigger.definition.source;
      const previous = trigger.thresholdValue;
      const value = state.read(key, owner);
      trigger.thresholdValue = value;
      const crossing = previous < threshold && value >= threshold ? 'rising'
        : previous > threshold && value <= threshold ? 'falling' : null;
      if (crossing && (direction === 'either' || direction === crossing)) {
        observe?.('crossings', trigger, { key, direction: crossing, value });
        pending.push({ trigger, match: { key, ...ownerFields(owner), threshold, direction: crossing, previous, value } });
      }
    }
    return firePending(time);
  }

  function evaluate(events, spatial, pressables, animationCompleted, frameTime, transitions = []) {
    const time = now();
    const controllerCasts = events.length ? new Map() : null;
    if (spatial) timers.collect(time, frameNumber);
    for (const trigger of triggers.values()) {
      if (trigger.born === frameNumber || triggers.get(trigger.id) !== trigger || !trigger.enabled || trigger.consumed) continue;
      const { source } = trigger.definition;
      if (source.type === 'controller' && events.some(event =>
        event.hand === source.hand && event.event === source.event && buttons[event.button] === source.button)) {
        if (source.intersection) {
          if (time < trigger.nextTime) continue;
          try {
            const position = resolvePosition(source.intersection, resolve, { field: 'intersection', hand: source.hand });
            trigger.lastIntersection = { position };
            pending.push({ trigger, match: trigger.lastIntersection });
          } catch (error) {
            if (!(error instanceof OperationError)) throw error;
            trigger.lastIntersection = { code: error.code };
          }
        } else if (!source.cast) pending.push({ trigger });
        else if (time >= trigger.nextTime) {
          const { from, to, set } = source.cast;
          const key = JSON.stringify([from, to, set]);
          if (!controllerCasts.has(key)) controllerCasts.set(key, queries.castBetween({ from, to, set }));
          const cast = controllerCasts.get(key);
          trigger.lastCast = cast;
          trigger.lastCastRejection = castRejection(cast, source.cast, state);
          if (trigger.lastCastRejection === null) {
            observe?.('hits', trigger, cast.hit);
            pending.push({ trigger, match: cast.hit });
          }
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
        const clear = source.geometry === 'physics' ? colliderSight(source) : queries.sight(source);
        if (clear !== null && trigger.overlap !== null && clear !== trigger.overlap &&
            source.event === (clear ? 'clear' : 'blocked')) pending.push({ trigger });
        trigger.overlap = clear;
      }
      if (!spatial || source.type !== 'spatial') continue;
      const volume = volumes.get(source.volume);
      const frame = volume?.enabled && resolve(volume.definition.anchor);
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
    if (timers.expire(time, fireTimer, observe)) fired = true;
    for (const {id,match} of transitions) {
      for (const trigger of triggers.values()) {
        const source = trigger.definition.source;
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
    registry.registerDefinition(behaviorLiveOperations.inspectVolume, ({ id }) => {
      const { definition, enabled } = getVolume(id);
      return { id, source: 'runtime', enabled, authoredEnabled: definition.enabled ?? true };
    });
    registry.registerDefinition(behaviorLiveOperations.cast, queries.cast);
    registry.registerDefinition(behaviorLiveOperations.spatialQuery, queries.query);
    registry.registerDefinition(action, ({ actions }) => {
      validateFlow(actions, undefined, actionSchema, state.read);
      leaves(actions).forEach(validateRandomAction);
      const streams = randomActions(actions);
      const batch = executeBatch(actions, undefined, streams);
      const random = inspectRandom(streams);
      return random.length ? { ...batch, random } : batch;
    });
    registry.registerDefinition(behaviorLiveOperations.inspectState, state.inspect);
    registry.registerDefinition(behaviorLiveOperations.inspectAllState, state.inspectAll);
    registry.registerDefinition(behaviorLiveOperations.inspectTimer, timers.inspect);
    registry.registerDefinition(invoke, ({ id }) => {
      const trigger = get(id);
      if (trigger.definition.source.type === 'navigation' || trigger.update || usesDeltaTime(trigger.definition.actions, trigger.definition.condition)) {
        throw new OperationError('INVALID_PARAMETERS', 'This trigger requires a viewer frame or timer expiration.');
      }
      if (trigger.definition.source.intersection || trigger.definition.source.cast || leaves(trigger.definition.actions).some(action => usesMatchedTarget(action) || needsContact(action) || usesContactPosition(action) || usesContactNormal(action))) {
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
      const { definition, update, lastCondition, enabled, consumed, overlap, last, lastCast, lastCastRejection, lastIntersection, nextTime, random: streams } = get(id);
      const random = inspectRandom(streams);
      return { id, enabled, consumed, overlap, last, cooldownRemaining: Math.max(0, nextTime - now()),
        ...(update && { update: { ...update } }),
        ...(definition.condition && { lastCondition: lastCondition ?? null }),
        ...(lastIntersection && { lastIntersection }), ...(lastCast !== undefined ? { lastCast, lastCastRejection } : {}), ...(random.length ? { random } : {}) };
    });
  }

  return { sync, evaluate, register,
    registrations: () => ({ triggers: triggers.size, volumes: volumes.size, timers: timers.size() }),
    read: state.read, beginFrame(seconds) { frameNumber++; frameSeconds = seconds; }, motions: motions.owners,
    collision(a, b, event) {
      const time = now();
      for (const trigger of [...triggers.values()]) {
        const { source } = trigger.definition;
        if (source.type === 'physics' && source.event === event &&
            (source.physics === a || source.physics === b)) fire(trigger, time);
      }
    },
    advanceMotions: dt => motions.advance(dt, now(), fire) };
}
