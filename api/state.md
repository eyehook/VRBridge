# Scene state and conditions

[API overview](../API.md) · [Scene state](#scene-state) · [State actions](#state-actions) · [Conditional actions and trigger conditions](#conditional-actions-and-trigger-conditions) · [State threshold triggers](#state-threshold-triggers)

## Scene state

Declare scene-wide or group-owned keys with a finite JSON number (integer or fractional), boolean, or string. A key is a case-sensitive string of 1–128 characters. Each store holds up to 256 keys, with 1,024 declarations total across the scene and all groups. The initial value sets the key's type for the life of its declaration.

| Operation | Parameters | Result |
| --- | --- | --- |
| `state.create` | `{ "key": "score", "initial": 0 }` | Saved definition `{ "key": "score", "initial": 0 }` |
| `state.update` | `{ "key": "score", "initial": 10 }` | Updated saved definition of the same type |
| `state.get` | `{ "key": "score" }` | Saved definition |
| `state.list` | `{}` | Saved definitions in declaration order |
| `state.delete` | `{ "key": "score" }` | Removed key as `{ "key": "score" }` |
| `state.inspect` | `{ "key": "score" }` | Live value as `{ "source": "runtime", "key": "score", "value": 100 }` |
| `state.inspectAll` | `{}` | Live store as `{ "source": "runtime", "entries": [{ "key": "score", "value": 100 }] }` |

Every operation above accepts an optional `owner` such as `{"ref":"entity","id":"group-17"}`. Use a saved group ID. Omission always selects the scene store, even inside an assembly. Lists and `state.resetAll` address one store. Group entries include their owner. Use the dynamic `hitOwner` only inside a [typed controller cast trigger](player-spatial.md#segment-casts-and-line-of-sight). Use `spawn.inspect` for state owned by a live copy.

Set the owner independently on each action target, state operand (including clamp bounds), condition operand and `stateThreshold` source. This action subtracts the scene's `hp` from one group's `hp`.

```json
{"type":"state.subtract","owner":{"ref":"entity","id":"group-17"},"key":"hp","operand":{"state":"hp"}}
```

[Group state example](../examples/group-state.json) creates two empty groups with independent starting values of 5 and a scene value of 1. A falling crossing at zero on the left group increments the scene value. Use the returned group IDs to inspect or change either group.

`scene.summary` lists all declarations with their types and owners. Scoped trigger links include `conditionRefs` and `stateRefs` alongside the key lists, with `resetOwners` for nested group resets. Query `scene.dependencies` with `{"kind":"state","id":"hp","owner":{"ref":"entity","id":"group-17"}}` for a group's key. Remove dependent triggers and owned declarations before deleting or ungrouping an owner. Deletion previews report blockers. `scene.clone` with `behaviors:"internal"` copies owned declarations with fresh generations and remaps internal owner references. Scene-wide state stays shared.

Initial definitions save immediately with the scene. In the scene file they appear under `behaviors.state` as rows with optional `owner`, the key in `id`, the initial value in `definition.initial`, and a declaration identity in `generation`. Use the public operations to edit those definitions. `scene.summary` includes key names, types, and the keys referenced by each state action. `scene.validateBatch` can dry-run state edits alongside trigger authoring. To delete a key referenced by a saved trigger, first edit or remove that trigger. `scene.clear` removes all state declarations with the scene's behaviors.

A new viewer initializes its live store from the saved values before startup timers and behavior evaluation. Reloading the scene initializes a fresh store. An existing viewer reconnecting to the same bridge keeps live values for declarations that survived the disconnect. Adding a key initializes its live value, updating an initial value changes the next reset without replacing the current live value, and removing a declaration drops its live value. A deleted and redeclared key initializes from the new declaration, including after reconnect. Runtime actions execute locally and never write to the saved definition. The two inspect operations sample the connected viewer on demand and return `DISCONNECTED` when no viewer is available. A missing key returns `OBJECT_NOT_FOUND`.

### State actions

Use any state action in a trigger's ordered `actions` list. Use `action.execute` to execute an ordered list immediately. Each action sees the live results of preceding actions. Use `{"literal": value}` for a literal operand or `{"state": "otherKey"}` to read a declared key at execution time. For example, the string literal `{"literal":"bonus"}` is the text “bonus”.

| Action type | Allowed target value | Fields besides `type` | Effect |
| --- | --- | --- | --- |
| `state.set` | Any | `key`, `operand` | Replace with a value of the declared type |
| `state.reset` | Any | `key` | Restore the saved initial value |
| `state.resetAll` | One store | Optional `owner` | Restore the selected store’s saved initial values |
| `state.add`, `state.subtract`, `state.multiply`, `state.divide` | Number | `key`, `operand` | Apply the indicated arithmetic |
| `state.modulo` | Number | `key`, `operand` | Take the remainder, with the sign of the dividend for a nonzero result |
| `state.min`, `state.max` | Number | `key`, `operand` | Keep the smaller or larger value |
| `state.clamp` | Number | `key`, `min`, `max` | Constrain the value to the inclusive range. Both bounds use operand syntax |
| `state.toggle` | Boolean | `key` | Invert the value |
| `state.and`, `state.or` | Boolean | `key`, `operand` | Apply logical AND or OR |
| `state.append` | String | `key`, `operand` | Concatenate the operand after the current value |

Reset actions restore state entries and can cause a state threshold crossing. Values and operands must match the declared types exactly. VRBridge rejects undeclared keys, duplicate declarations, incompatible type changes, division or remainder by zero, reversed clamp bounds, and non-finite numbers or results. Saved triggers are checked when authored and loaded. Live operands may still make an action fail at execution time. The failed action leaves its target unchanged. An ordered sequence stops at the failing action and keeps earlier effects. Check `action.execute` under `result.error` or `trigger.inspect` under `last.error`.

For example, with `score` initially 100 and `bonus` initially 50, the following `trigger.create` parameters set `score` to 300 when the right trigger is pressed in Default mode.

```json
{
  "source": { "type": "controller", "hand": "right", "button": "trigger", "event": "press" },
  "actions": [
    { "type": "state.add", "key": "score", "operand": { "state": "bonus" } },
    { "type": "state.multiply", "key": "score", "operand": { "literal": 2 } }
  ]
}
```

Bind an existing timer expiration or pressable event the same way. To restore the initial values from a reset button, use `[{ "type": "state.resetAll" }]` as that trigger's action list.

### Conditional actions and trigger conditions

Use a trigger's optional `condition` to decide whether an event fires it. Use a `flow.if` action to choose what happens partway through a list. Both run locally, even after disconnect. For example, declare boolean `powerOn` and numeric `credits` and `price` keys and a boolean `declined` key, then use these `trigger.create` parameters.

```json
{
  "source": { "type": "controller", "hand": "right", "button": "trigger", "event": "press" },
  "condition": { "op": "eq", "left": { "state": "powerOn" }, "right": { "literal": true } },
  "actions": [{
    "type": "flow.if",
    "condition": { "op": "gte", "left": { "state": "credits" }, "right": { "state": "price" } },
    "then": [
      { "type": "state.subtract", "key": "credits", "operand": { "state": "price" } },
      { "type": "state.set", "key": "declined", "operand": { "literal": false } }
    ],
    "else": [{ "type": "state.set", "key": "declined", "operand": { "literal": true } }]
  }]
}
```

With power off, the press is discarded. With power on, the example deducts the price only when credits suffice and records whether the purchase was declined.

- Use `eq` or `ne` for equality or inequality between two values of the same type. Strings are case-sensitive. Use `lt`, `lte`, `gt`, or `gte` for numeric ordering. Operands can be literals, declared state keys or [`deltaTime`](triggers.md#frame-updates) in update and timer triggers.
- Combine tests with `{"op":"all","conditions":[...]}` or `{"op":"any","conditions":[...]}`. Both require a nonempty list and stop left to right when the answer is known. Invert one test with `{"op":"not","condition":{...}}`.
- After checking enablement, consumption and cooldown, each eligible trigger reads live state immediately before firing in normal dispatch order. False skips the event without consuming `once` or starting cooldown. A later state change never replays it. The same rule applies to eligible manual invocations.
- A `flow.if` reads live state once when reached, including earlier effects. It runs only the selected list in order with the original event context and batch clock. Skipped branches consume no random draws. Execution resumes after the conditional, including when false with no `else`. A failure stops the entire list and keeps earlier effects. A fired trigger keeps its usual consumption and cooldown.
- Supply a nonempty `then` and, if present, a nonempty `else`. Both branches must validate, including target references and event requirements. Each trigger or immediate request allows 32 actions total counting conditional nodes and both branches, four nested conditionals, 64 condition nodes including the trigger condition, and eight levels per condition tree. A comparison counts as one node.
- Use `action.execute` with an action list containing the conditional. Batch counts and indexes refer to top-level actions. Results and `trigger.inspect.last` include `branches` in execution order with `result`, `selected` (`then`, `else` or `none`) and a JSON Pointer `path`. Nested errors and bursts identify the step, e.g. `/actions/0/then/2`. Random sample paths remain relative to the indexed action.
- For guarded triggers, `trigger.inspect.lastCondition` is null before evaluation and then reports `result` and viewer `actionMs`, even on rejection. `last` still describes the last actual firing. Use `scene.summary` for guard keys, conditional counts and referenced state keys, `trigger.get` for the saved tree and `scene.dependencies` for links. Preview deletions with `scene.delete` and `preview:true`. Losing a required target removes its entire enclosing top-level conditional, and removing the last action removes the trigger.

### State threshold triggers

Use a numeric state key in a `trigger.create` source. This example dismisses an indicator when the number of remaining bricks reaches zero or below.

```json
{
  "source": {"type":"stateThreshold","key":"bricksRemaining","threshold":0,"direction":"falling"},
  "actions": [{"type":"entity.setVisible","target":"object-1","value":false}]
}
```

`rising` matches a change from below the threshold to at or above it. `falling` matches a change from above to at or below it. `either` matches both. Starting at the threshold or holding a value does not fire a trigger. Loading, creating or editing the trigger, re-enabling it, and `trigger.rearm` take a fresh baseline.

The viewer checks changed state after other trigger phases, including timers. It compares the previous sampled value with the final value for the frame. An intermediate crossing that reverses before sampling does not fire. Matches are collected before their actions run, then dispatched in trigger creation order. A threshold action that changes state can produce another crossing on the next frame. Enablement, `once`, and cooldown use the usual trigger rules. Ignored cooldown crossings are not replayed.

The trigger works locally after the bridge disconnects. `trigger.inspect` reports the latest crossing in `last.match` with `key`, optional `owner`, `threshold`, actual `direction`, `previous`, and `value`. Saved definitions require an existing numeric key, and `state.delete` rejects removing a key used by a threshold trigger.
