import { createSpatialTest, volumeOutline } from './detection.js';
import { behaviorLiveOperations, isTimerAction } from './behavior-schema.js';
import { OperationError } from './operations.js';
import { createSceneStateStore, isStateAction } from './scene-state.js';
import { createTimers } from './timers.js';

const pressableEvents = ['cancel', 'release', 'contact', 'press'];
const buttons = ['trigger', 'grip', 'touchpad', 'thumbstick', 'primary', 'secondary'];
const unknown = id => new OperationError('OBJECT_NOT_FOUND', `No runtime target has ID ${id}.`);

export function createBehaviorRuntime(scene, resolve, apply, now = () => performance.now() / 1000) {
  const overlap = createSpatialTest();
  let triggers = new Map();
  let volumes = new Map();
  const pending = [];
  const pendingPressable = Object.fromEntries(pressableEvents.map(event => [event, []]));
  const state = createSceneStateStore();
  const timers = createTimers(now);
  const timerTriggers = new Map();

  function sync(definitions = {}, reset = false, edited = {}) {
    state.sync(definitions.state, reset);
    timers.sync(definitions.timer, reset, edited.timer);
    const nextVolumes = new Map();
    for (const { id, definition } of definitions.volume ?? []) {
      const previous = volumes.get(id);
      const signature = JSON.stringify(definition);
      if (!reset && edited.volume !== id && previous?.signature === signature) nextVolumes.set(id, previous);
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

    const nextTriggers = new Map();
    for (const { id, definition } of definitions.trigger ?? []) {
      const previous = triggers.get(id);
      const signature = JSON.stringify(definition);
      const volume = definition.source.volume;
      if (!reset && edited.trigger !== id && previous?.signature === signature) {
        if (priorVolumes.get(volume) !== volumes.get(volume)) previous.overlap = null;
        nextTriggers.set(id, previous);
      } else {
        nextTriggers.set(id, { id, definition, signature, enabled: definition.enabled ?? true,
          consumed: !reset && previous?.consumed ? true : false, overlap: null,
          nextTime: reset ? 0 : previous?.nextTime ?? 0, last: reset ? null : previous?.last ?? null });
      }
    }
    triggers = nextTriggers;
    timerTriggers.clear();
    for (const trigger of triggers.values()) {
      const { source } = trigger.definition;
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

  function execute(action, batchTime, time) {
    if (isStateAction(action.type)) {
      state.execute(action);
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
        trigger.overlap = null;
      }
      return;
    }
    apply(action, batchTime);
  }

  function executeBatch(actions) {
    const last = { completed: 0, actionMs: performance.now() };
    const time = now();
    for (const action of actions) {
      try {
        execute(action, last.actionMs, time);
        last.completed++;
      } catch (error) {
        last.error = { index: last.completed, message: error.message };
        break;
      }
    }
    return last;
  }

  function fire(trigger, time) {
    if (!trigger.enabled || trigger.consumed || time < trigger.nextTime) return { fired: false };
    trigger.nextTime = time + (trigger.definition.cooldown ?? 0);
    trigger.consumed = trigger.definition.once ?? false;
    const last = { fired: true, ...executeBatch(trigger.definition.actions) };
    trigger.last = last;
    return last;
  }

  function fireTimer(key, time) {
    let fired = false;
    for (const trigger of timerTriggers.get(key) ?? []) {
      if (fire(trigger, time).fired) fired = true;
    }
    return fired;
  }

  function evaluate(events, spatial, pressables) {
    const time = now();
    if (spatial) timers.collect(time);
    for (const trigger of triggers.values()) {
      if (!trigger.enabled || trigger.consumed) continue;
      const { source } = trigger.definition;
      if (source.type === 'controller' && events.some(event =>
        event.hand === source.hand && event.event === source.event && buttons[event.button] === source.button)) {
        pending.push(trigger);
      }
      if (source.type === 'thumbstick' && events.some(event =>
        event.hand === source.hand && event.event === source.event && event.direction === source.direction)) {
        pending.push(trigger);
      }
      if (source.type === 'pressable' && pressables?.hasEvent(source.pressable, source.event)) {
        pendingPressable[source.event].push(trigger);
      }
      if (!spatial || source.type !== 'spatial') continue;
      const volume = volumes.get(source.volume);
      const frame = volume && resolve(volume.definition.anchor);
      const target = frame && resolve(source.target.anchor);
      const next = frame && target ? overlap(volume.definition.shape, frame, target, source.target) : null;
      if (next !== null && trigger.overlap !== null && next !== trigger.overlap &&
          source.event === (next ? 'enter' : 'exit')) pending.push(trigger);
      trigger.overlap = next;
    }
    let fired = false;
    for (const trigger of pending) if (fire(trigger, time).fired) fired = true;
    pending.length = 0;
    if (!spatial) return fired;
    for (const event of pressableEvents) {
      const batch = pendingPressable[event];
      for (const trigger of batch) if (fire(trigger, time).fired) fired = true;
      batch.length = 0;
    }
    if (timers.expire(time, fireTimer)) fired = true;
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
    registry.registerDefinition(behaviorLiveOperations.batch, ({ actions }) => executeBatch(actions));
    registry.registerDefinition(behaviorLiveOperations.inspectState, state.inspect);
    registry.registerDefinition(behaviorLiveOperations.inspectAllState, state.inspectAll);
    registry.registerDefinition(behaviorLiveOperations.inspectTimer, timers.inspect);
    registry.registerDefinition(invoke, ({ id }) => fire(get(id), now()));
    registry.registerDefinition(rearm, ({ id }) => {
      const trigger = get(id);
      trigger.consumed = false;
      trigger.nextTime = 0;
      trigger.overlap = null;
      return { id, consumed: false };
    });
    registry.registerDefinition(inspect, ({ id }) => {
      const { enabled, consumed, overlap, last, nextTime } = get(id);
      return { id, enabled, consumed, overlap, last, cooldownRemaining: Math.max(0, nextTime - now()) };
    });
    registry.registerDefinition(action, definition => {
      execute(definition, undefined, now());
      return { applied: true };
    });
  }

  return { sync, evaluate, register };
}
