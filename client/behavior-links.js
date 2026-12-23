import { conditionRefs } from './conditions.js';
import { isPhysicsTransition, isTimerAction, targetsSavedTimer } from './behavior-schema.js';
import { isStateAction, stateActionRefs } from './scene-state.js';

// Only visit typed reference fields. Names, state literals and temporary
// timer names may be identical to IDs and must never be rewritten.
export function visitBehavior(kind, d, visit) {
  const anchor = (value, path) => {
    if (value?.ref === 'entity') visit('entity', value, 'id', path + '.id');
  };
  if (kind === 'navigation') {
    visit('entity', d, 'target', 'target');
    visit('navMap', d, 'mapId', 'mapId');
    anchor(d.destination, 'destination');
  }
  if (kind === 'navMap') for (const field of ['colliders','obstacles']) {
    d.settings[field]?.forEach((o,i)=>visit('physics', o, 'physics', 'settings.' + field + '[' + i + '].physics'));
  }
  if (kind === 'volume') {
    anchor(d.anchor, 'anchor');
    anchor(d.owner, 'owner');
  }
  if (kind === 'physics' || kind === 'motion' || kind === 'pressable') visit('entity', d, 'target', 'target');
  if (kind === 'control') {
    d.inputs.forEach((input, i) => {
      if (input.pressable) visit('pressable', input, 'pressable', `inputs[${i}].pressable`);
    });
    d.tracks.forEach((_, i) => visit('animation', d.tracks, i, `tracks[${i}]`));
  }
  if (kind !== 'trigger') return;
  const { source, actions } = d;
  for (const key of ['navigation', 'physics', 'motion', 'volume', 'timer', 'animation', 'pressable']) {
    if (source[key] && source.scope !== 'temporary') visit(key, source, key, 'source.' + key);
  }
  function stateLink(ref, path) {
    if (ref.owner?.ref === 'hitOwner') return;
    visit('state', ref, 'key', path);
    anchor(ref.owner, path + '.owner');
  }
  if (source.key) stateLink(source, 'source.key');
  anchor(source.from, 'source.from');
  anchor(source.to, 'source.to');
  if (source.cast) {
    anchor(source.cast.from, 'source.cast.from');
    anchor(source.cast.to, 'source.cast.to');
    if (source.cast.volume) visit('volume', source.cast, 'volume', 'source.cast.volume');
  }
  source.exclude?.forEach((_, i) => visit(source.geometry === 'physics' ? 'physics' : 'volume', source.exclude, i, `source.exclude[${i}]`));
  source.targets?.forEach((target, i) => anchor(target.anchor, `source.targets[${i}].anchor`));
  for (const ref of conditionRefs(d.condition)) stateLink(ref, 'condition');
  function walk(list, base) {
    list.forEach((action, i) => {
      const path = base + '[' + i + ']';
      if (action.type === 'flow.if') {
        for (const ref of conditionRefs(action.condition)) stateLink(ref, path + '.condition');
        walk(action.then, path + '.then');
        if (action.else) walk(action.else, path + '.else');
        return;
      }
      anchor(action.position, path + '.position');
      if (action.position?.type === 'cast') {
        anchor(action.position.from, path + '.position.from');
        anchor(action.position.to, path + '.position.to');
      }
      if (action.type === 'model.setGaze') anchor(action.lookAt, path + '.lookAt');
      if (action.type === 'navigation.pursue') anchor(action.anchor, path + '.anchor');
      if (action.soundId) {
        visit('sound', action, 'soundId', `${path}.soundId`);
        anchor(action.anchor, `${path}.anchor`);
      }
      if (action.type === 'player.attach') {
        visit('entity', action, 'targetId', `${path}.targetId`);
        if (action.suspendWithPlayer) visit('animation', action.suspendWithPlayer, 'animationId',
          `${path}.suspendWithPlayer.animationId`);
      }
      if (action.pathId) visit('path', action, 'pathId', `${path}.pathId`);
      if (action.type === 'animation.crossfade') visit('animation', action, 'from', `${path}.from`);
      if (action.type === 'animation.crossfade' || action.type === 'animation.setWeight') {
        action.targets?.forEach((_, index) => visit('entity', action.targets, index, `${path}.targets[${index}]`));
      }

      if (isPhysicsTransition(action.type)) {
        action.targets.forEach((_, index) => visit('physics', action.targets, index, `${path}.targets[${index}]`));
      }
      if (isStateAction(action.type)) {
        if (action.type === 'state.resetAll') anchor(action.owner, path + '.owner');
        for (const ref of stateActionRefs(action)) stateLink(ref, path);
      }
      if (typeof action.target !== 'string' || (isTimerAction(action.type) && !targetsSavedTimer(action))) return;
      const prefix = action.type.split('.')[0];
      visit(['particles', 'model'].includes(prefix) ? 'entity' : prefix, action, 'target', `${path}.target`);
    });
  }
  walk(actions, 'actions');
}
