import { OperationError, wasEdited } from './operations.js';

const maxTemporaryTimers = 256;
const timerKey = (id, scope) => `${scope}:${id}`;

export function createTimers(now) {
  const timers = new Map();
  const active = new Map();
  const due = [];
  let order = 0;
  let temporaryCount = 0;

  function create(id, scope, definition, signature, registration = order++) {
    const key = timerKey(id, scope);
    const timer = { id, scope, key, definition, signature, order: registration, deadline: null, generation: 0,
      expirations: 0, lastExpiredAt: null };
    timers.set(key, timer);
    return timer;
  }

  function start(timer, time) {
    timer.generation++;
    timer.previousTime = time;
    timer.deadline = time + timer.definition.delay;
    active.set(timer.key, timer);
  }

  function stop(timer) {
    timer.generation++;
    timer.deadline = null;
    active.delete(timer.key);
  }

  function remove(timer) {
    stop(timer);
    timers.delete(timer.key);
  }

  function sync(rows = [], reset, edited, frame) {
    if (reset) {
      timers.clear();
      active.clear();
      due.length = 0;
      order = 0;
      temporaryCount = 0;
    }
    const keys = new Set();
    const time = now();
    for (const { id, definition, spawn } of rows) {
      const key = timerKey(id, 'saved');
      keys.add(key);
      const previous = timers.get(key);
      const signature = JSON.stringify(definition);
      if (!wasEdited(edited, id) && previous?.signature === signature) continue;
      if (previous) remove(previous);
      const timer = create(id, 'saved', definition, signature, previous?.order);
      if (spawn) timer.born = frame;
      if (definition.autoStart) start(timer, time);
    }
    for (const timer of timers.values()) {
      if (timer.scope === 'saved' && !keys.has(timer.key)) remove(timer);
    }
  }

  function lookup(id, scope) {
    const timer = timers.get(timerKey(id, scope));
    if (!timer) throw new OperationError('OBJECT_NOT_FOUND', `No ${scope} timer has that ID.`);
    return timer;
  }

  function execute({ type, target, scope = 'saved', delay, interval }, time) {
    if (type === 'timer.create') {
      if (timers.has(timerKey(target, 'temporary'))) {
        throw new OperationError('INVALID_PARAMETERS', 'That temporary timer already exists. Start it again or delete it first.');
      }
      if (temporaryCount >= maxTemporaryTimers) {
        throw new OperationError('OBJECT_LIMIT', 'Too many temporary timers. Delete one before creating another.');
      }
      temporaryCount++;
      start(create(target, 'temporary', { delay, interval }), time);
      return;
    }
    if (type === 'timer.delete') {
      remove(lookup(target, 'temporary'));
      temporaryCount--;
      return;
    }
    const timer = lookup(target, scope);
    if (type === 'timer.start') start(timer, time);
    else stop(timer);
  }

  function collect(time, frame) {
    for (const timer of active.values()) {
      if (timer.born !== undefined && timer.born === frame) continue;
      if (timer.deadline <= time) due.push({ timer, deadline: timer.deadline, generation: timer.generation });
    }
    if (due.length > 1) due.sort((a, b) => a.deadline - b.deadline ||
      Number(a.timer.born !== undefined) - Number(b.timer.born !== undefined) || a.timer.order - b.timer.order);
  }

  function expire(time, emit, observe) {
    let fired = false;
    for (const { timer, deadline, generation } of due) {
      if (timer.generation !== generation) {
        if (timer.born !== undefined) observe?.('discarded', { spawn: timer.id.split('/')[0] });
        continue;
      }
      timer.expirations++;
      const deltaTime = Math.max(0, time - timer.previousTime);
      timer.previousTime = time;
      timer.lastExpiredAt = time;
      const { interval } = timer.definition;
      if (interval !== undefined) {
        // Skip missed intervals while keeping the original repeat phase.
        const elapsed = Math.floor((time - deadline) / interval) + 1;
        const next = deadline + elapsed * interval;
        timer.deadline = next > time ? next : next + interval;
      } else if (timer.scope === 'temporary') {
        remove(timer);
        temporaryCount--;
      } else stop(timer);
      if (emit(timer.key, time, deltaTime)) fired = true;
    }
    due.length = 0;
    return fired;
  }

  function inspect({ id, scope = 'saved' }) {
    const { deadline, expirations, lastExpiredAt } = lookup(id, scope);
    return { id, scope, running: deadline !== null, remaining: deadline === null ? null : Math.max(0, deadline - now()),
      expirations, lastExpiredAt };
  }

  return {
    sync, execute, collect, expire, inspect,
    size: () => timers.size,
    sourceKey: ({ timer, scope = 'saved' }) => timerKey(timer, scope),
  };
}
