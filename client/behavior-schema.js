import { object } from './operations.js';
import { tuple } from './api-schema.js';
import { parentReferences } from './parenting.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const boolean = { type: 'boolean' };
const positive = { type: 'number', minimum: 0.001, maximum: 1000 };
const time = { type: 'number', minimum: 0 };
const tagged = (key, value, fields = {}, optional = []) =>
  object({ [key]: { enum: [value] }, ...fields }, [key, ...Object.keys(fields).filter(field => !optional.includes(field))]);
const choices = (...schemas) => ({ oneOf: schemas });
const list = (items, maxItems = 256) => ({ type: 'array', items, maxItems });
const anchor = choices(tagged('kind', 'entity', { id }), tagged('kind', 'reference', { reference: { enum: parentReferences } }));
const target = object({ anchor, dimensions: tuple(3, positive), offset: tuple(3) }, ['anchor']);
const shape = choices(
  tagged('type', 'sphere', { radius: positive }),
  tagged('type', 'box', { dimensions: tuple(3, positive) }),
  tagged('type', 'cone', { length: positive, halfAngle: { type: 'number', minimum: 0.001, maximum: 89.9 } }),
);
const source = choices(
  tagged('type', 'spatial', { event: { enum: ['enter', 'exit'] }, volume: id, target }),
  tagged('type', 'controller', {
    hand: { enum: ['left', 'right'] }, event: { enum: ['press', 'release'] },
    button: { enum: ['trigger', 'grip', 'touchpad', 'thumbstick', 'primary', 'secondary'] },
  }),
  tagged('type', 'manual'),
);

export const actionSchema = choices(
  ...['animation.play', 'animation.pause', 'animation.resume', 'particles.play', 'particles.pause',
    'particles.resume', 'particles.reset'].map(type => tagged('type', type, { target: id })),
  tagged('type', 'animation.seek', { target: id, time }),
  ...['particles.setEnabled', 'entity.setVisible', 'trigger.setEnabled'].map(type =>
    tagged('type', type, { target: id, value: boolean })),
);

const volume = object({ anchor, shape, debug: boolean }, ['anchor', 'shape']);
const trigger = object({
  name: id, source, actions: { ...list(actionSchema, 32), minItems: 1 },
  enabled: boolean, once: boolean, cooldown: time,
}, ['source', 'actions']);

const operation = (name, description, parameters, response) => ({ name, description, parameters, response });
const byId = object({ id }, ['id']);
export const behaviorCollections = Object.fromEntries(Object.entries({ volume, trigger }).map(([kind, definition]) => {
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
export const behaviorLiveOperations = {
  invoke: operation('trigger.invoke', 'Fire an enabled trigger in the viewer, subject to one-shot and cooldown rules.', byId, runtime),
  rearm: operation('trigger.rearm', 'Clear runtime consumption and cooldown.', byId, runtime),
  inspect: operation('trigger.inspect', 'Inspect runtime overlap, consumption, enablement and last action outcomes.', byId, runtime),
  execute: operation('action.execute', 'Execute one temporary action in the viewer.', actionSchema, runtime),
};
