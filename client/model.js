import { AnimationClip, AnimationUtils, PropertyBinding } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { createResourceCache } from './resource-cache.js';
import { createPoseMixer } from './animation.js';
import { createModelControl } from './model-control.js';

function dispose({ scene }) {
  const resources = new Set();
  scene.traverse(node => {
    if (node.skeleton) resources.add(node.skeleton);
    if (!node.isMesh) return;
    resources.add(node.geometry);
    resources.add(node.material);
    for (const value of Object.values(node.material)) if (value?.isTexture) resources.add(value);
  });
  const images = new Set();
  for (const resource of resources) {
    if (resource.isTexture && resource.image?.close) images.add(resource.image);
    resource.dispose();
  }
  for (const image of images) image.close();
}

export function createModelCache() {
  return createResourceCache(async (id, signal) => {
    const response = await fetch('/models/' + id, { signal });
    if (!response.ok) throw new Error('Model unavailable: ' + id);
    return new GLTFLoader().parseAsync(await response.arrayBuffer(), '');
  }, dispose);
}

export function instantiateModel(asset, parent, lease) {
  const root = clone(asset.scene);
  parent.add(root);
  const mixer = createPoseMixer(root, track => {
    const source = asset.animations[track.clipIndex];
    if (!source) throw new Error('Missing model animation ' + track.modelClip);
    const channels = source.tracks.filter(channel =>
      (!track.mask || track.mask.includes(PropertyBinding.parseTrackName(channel.name).nodeName)) &&
      (!track.channelNames || track.channelNames.has(channel.name)));
    // Each binding needs a distinct clip identity even for two plays of the
    // same source. Share sample buffers unless converting to additive deltas.
    const clip = new AnimationClip(source.name, source.duration, channels);
    if (track.blend === 'additive') {
      clip.tracks = channels.map(channel => channel.clone());
      AnimationUtils.makeClipAdditive(clip, 0, source);
    }
    return clip;
  });
  let indexed, indexedGait, channels, gaitTracks = [];
  function createGaitTracks(definition, now) {
    if (!definition) return [];
    const idleIndex = asset.animations.findIndex(clip => clip.name === definition.idle);
    const walkIndex = asset.animations.findIndex(clip => clip.name === definition.walk);
    if (idleIndex < 0 || walkIndex < 0) throw new Error('Missing locomotion clip.');
    const idle = asset.animations[idleIndex], walk = asset.animations[walkIndex];
    const walking = new Set(walk.tracks.map(channel => channel.name));
    const shared = new Set(idle.tracks.filter(channel => walking.has(channel.name)).map(channel => channel.name));
    const independent = new Set(idle.tracks.filter(channel => !walking.has(channel.name)).map(channel => channel.name));
    const track = (clip, clipIndex, names, playback) => ({ modelClip: clip.name, clipIndex, duration: clip.duration,
      channelNames: names, loop: 'repeat', playback });
    const clock = { status: 'playing', phase: 0, anchor: now, speed: 1 };
    return [track(idle, idleIndex, shared, clock), track(walk, walkIndex, undefined, {status: 'paused', phase: 0, anchor: now, speed: 1}),
      ...(independent.size ? [track(idle, idleIndex, independent, clock)] : [])];
  }
  const control = createModelControl(root);
  return {
    control,
    evaluate(tracks, now, weight, gait) {
      control.restore();
      if (indexedGait !== gait) {
        indexedGait = gait;
        gaitTracks = createGaitTracks(gait?.definition, now);
        indexed = undefined;
      }
      if (indexed !== tracks) {
        indexed = tracks;
        channels = [...gaitTracks, ...tracks.filter(track => track.modelClip)];
      }
      if (gait) {
        const [idle, walk, independent] = gaitTracks;
        idle.weight = 1 - gait.walkWeight;
        walk.weight = gait.walkWeight;
        walk.playback.phase = gait.phase * walk.duration;
        if (independent) independent.weight = 1;
      }
      mixer.evaluate(channels, now, gait ? (track, time) => gaitTracks.includes(track) ? track.weight : weight?.(track, time) ?? track.weight ?? 1 : weight);
    },
    shadows(data) {
      root.traverse(node => {
        if (!node.isMesh) return;
        node.castShadow = data.castShadow ?? false;
        node.receiveShadow = data.receiveShadow ?? false;
      });
    },
    dispose() {
      mixer.dispose();
      root.removeFromParent();
      root.traverse(node => node.skeleton?.dispose());
      lease.release();
    },
  };
}
