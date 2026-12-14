import { invalid, object, OperationError } from './operations.js';
import { operandSchema } from './scene-state.js';

const child = { type: 'object', description: 'Another condition. Maximum depth 8 and 64 total nodes per request or trigger.' };
export const conditionSchema = {
  description: 'Compare same-type state or literal operands. Ordering requires numbers. Logical operators short-circuit left to right.',
  oneOf: [
    object({ op: { enum: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] }, left: operandSchema, right: operandSchema }, ['op', 'left', 'right']),
    object({ op: { enum: ['all', 'any'] }, conditions: { type: 'array', items: child, minItems: 1, maxItems: 64 } }, ['op', 'conditions']),
    object({ op: { enum: ['not'] }, condition: child }, ['op', 'condition']),
  ],
};
const branch = { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object',
  description: 'Same action forms as enclosing list. Maximum 4 nested flow.if levels and 32 total actions including both branches.' } };
export const flowSchema = object({ type: { enum: ['flow.if'] }, condition: conditionSchema, then: branch, else: branch },
  ['type', 'condition', 'then']);

const operand = (value, read) => value.state === undefined ? value.literal : read(value.state);
export function evaluateCondition(c, read) {
  switch (c.op) {
    case 'all': return c.conditions.every(item => evaluateCondition(item, read));
    case 'any': return c.conditions.some(item => evaluateCondition(item, read));
    case 'not': return !evaluateCondition(c.condition, read);
  }
  const a = operand(c.left, read), b = operand(c.right, read);
  switch (c.op) {
    case 'eq': return a === b;
    case 'ne': return a !== b;
    case 'lt': return a < b;
    case 'lte': return a <= b;
    case 'gt': return a > b;
    case 'gte': return a >= b;
    default: throw new OperationError('INVALID_PARAMETERS', 'Unsupported condition operator.');
  }
}

// Recursive schema edges stay compact in api.describe. Check them before traversing user data.
export function validateFlow(actions, guard, schema, read) {
  let nodes = 0, count = 0;
  function fail(message) { throw new OperationError('INVALID_PARAMETERS', message); }
  function check(c, path, depth = 1) {
    if (depth > 8 || ++nodes > 64) fail(path + ' exceeds condition depth 8 or 64 total nodes.');
    const issue = invalid(c, conditionSchema, path);
    if (issue) fail(issue);
    if (c.conditions) c.conditions.forEach((item, i) => check(item, path + '/conditions/' + i, depth + 1));
    else if (c.condition) check(c.condition, path + '/condition', depth + 1);
    else {
      const type = typeof operand(c.left, read);
      if (type !== typeof operand(c.right, read)) fail(path + ' requires matching operand types.');
      if (!['eq', 'ne'].includes(c.op) && type !== 'number') fail(path + ' requires numeric operands.');
    }
  }
  function visit(list, prefix, depth) {
    for (const [i, action] of list.entries()) {
      const path = prefix + '/' + i;
      if (++count > 32) fail(path + ' exceeds 32 total actions.');
      if (depth) {
        const issue = invalid(action, schema, path);
        if (issue) fail(issue);
      }
      if (action.type !== 'flow.if') continue;
      if (depth >= 4) fail(path + ' exceeds 4 nested flow.if levels.');
      check(action.condition, path + '/condition');
      visit(action.then, path + '/then', depth + 1);
      if (action.else) visit(action.else, path + '/else', depth + 1);
    }
  }
  if (guard) check(guard, '/condition');
  visit(actions, '/actions', 0);
}

export function conditionKeys(c) {
  if (!c) return [];
  if (c.conditions) return c.conditions.flatMap(conditionKeys);
  if (c.condition) return conditionKeys(c.condition);
  return [c.left.state, c.right.state].filter(key => key !== undefined);
}

export function actionNodes(actions) {
  return actions.flatMap(a => a.type === 'flow.if' ? [a, ...actionNodes(a.then), ...actionNodes(a.else ?? [])] : [a]);
}

export const leaves = actions => actionNodes(actions).filter(a => a.type !== 'flow.if');
