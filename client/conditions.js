import { invalid, object, OperationError } from './operations.js';
import { deltaTimeOperand, operandSchema, isStateAction, stateActionRefs, readOperand, validateStateAction } from './scene-state.js';

import { authoredHitContext } from './hit-routing.js';

const comparisonOperand = { oneOf: [...operandSchema.oneOf, deltaTimeOperand] };
const child = { type: 'object', description: 'Another condition. Maximum depth 8 and 64 total nodes per request or trigger.' };
export const conditionSchema = {
  description: 'Compare same-type operands. Ordering requires numbers. Logical operators short-circuit left to right.',
  oneOf: [
    object({ op: { enum: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] }, left: comparisonOperand, right: comparisonOperand }, ['op', 'left', 'right']),
    object({ op: { enum: ['all', 'any'] }, conditions: { type: 'array', items: child, minItems: 1, maxItems: 64 } }, ['op', 'conditions']),
    object({ op: { enum: ['not'] }, condition: child }, ['op', 'condition']),
  ],
};
const branch = { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object',
  description: 'Same action forms as enclosing list. Maximum 4 nested flow.if levels and 32 total actions including both branches.' } };
export const flowSchema = object({ type: { enum: ['flow.if'] }, condition: conditionSchema, then: branch, else: branch },
  ['type', 'condition', 'then']);

export function evaluateCondition(c, context, deltaTime) {
  const { read, property } = context;
  switch (c.op) {
    case 'all': return c.conditions.every(item => evaluateCondition(item, context, deltaTime));
    case 'any': return c.conditions.some(item => evaluateCondition(item, context, deltaTime));
    case 'not': return !evaluateCondition(c.condition, context, deltaTime);
  }
  const a = readOperand(c.left, read, deltaTime, property), b = readOperand(c.right, read, deltaTime, property);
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

function timedCondition(c) {
  return c?.left?.ref === 'deltaTime' || c?.right?.ref === 'deltaTime' ||
    (c?.condition && timedCondition(c.condition)) || c?.conditions?.some(timedCondition);
}

export function usesDeltaTime(actions, guard) {
  return Boolean(timedCondition(guard)) || actions.some(a => a.type === 'flow.if'
    ? usesDeltaTime(a.then, a.condition) || (a.else && usesDeltaTime(a.else))
    : a.operand?.ref === 'deltaTime' || a.min?.ref === 'deltaTime' || a.max?.ref === 'deltaTime');
}

// Recursive schema edges stay compact in api.describe. Check them before traversing user data.
export function validateFlow(actions, guard, schema, read, source) {
  const cast = authoredHitContext(read, source?.cast?.match);
  let nodes = 0, count = 0;
  function fail(message) { throw new OperationError('INVALID_PARAMETERS', message); }
  function check(c, path, depth = 1) {
    if (depth > 8 || ++nodes > 64) fail(path + ' exceeds condition depth 8 or 64 total nodes.');
    const issue = invalid(c, conditionSchema, path);
    if (issue) fail(issue);
    if (c.conditions) c.conditions.forEach((item, i) => check(item, path + '/conditions/' + i, depth + 1));
    else if (c.condition) check(c.condition, path + '/condition', depth + 1);
    else {
      const type = typeof readOperand(c.left, cast.read, 0, cast.property);
      if (type !== typeof readOperand(c.right, cast.read, 0, cast.property)) fail(path + ' requires matching operand types.');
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
        if (isStateAction(action.type)) {
          for (const ref of stateActionRefs(action)) cast.read(ref.key, ref.owner);
        }
      }
      if (isStateAction(action.type)) {
        const operands = [action.operand, action.min, action.max];
        if (action.owner?.ref === 'hitOwner' || operands.some(value =>
          value?.owner?.ref === 'hitOwner' || value?.ref === 'hitProperty')) {
          if (action.type === 'state.resetAll' && !Object.keys(source?.cast?.match?.ownerState ?? {}).length) {
            fail('hitOwner resetAll requires a cast match with ownerState.');
          }
          validateStateAction(action, cast);
        }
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
  if (source?.type !== 'timer' && source?.type !== 'update' && usesDeltaTime(actions, guard)) {
    fail('deltaTime requires an update or timer trigger.');
  }
}

export function conditionRefs(c) {
  if (!c) return [];
  if (c.conditions) return c.conditions.flatMap(conditionRefs);
  if (c.condition) return conditionRefs(c.condition);
  return [c.left, c.right].filter(value => value.state !== undefined)
    .map(({ state: key, ...scope }) => ({ key, ...scope }));
}

export function actionNodes(actions) {
  return actions.flatMap(a => a.type === 'flow.if' ? [a, ...actionNodes(a.then), ...actionNodes(a.else ?? [])] : [a]);
}

export const leaves = actions => actionNodes(actions).filter(a => a.type !== 'flow.if');
