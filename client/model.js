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
    const channels = track.mask ? source.tracks.filter(channel =>
      track.mask.includes(PropertyBinding.parseTrackName(channel.name).nodeName)) : source.tracks;
    // Each binding needs a distinct clip identity even for two plays of the
    // same source. Share sample buffers unless converting to additive deltas.
    const clip = new AnimationClip(source.name, source.duration, channels);
    if (track.blend === 'additive') {
      clip.tracks = channels.map(channel => channel.clone());
      AnimationUtils.makeClipAdditive(clip, 0, source);
    }
    return clip;
  });
  let indexed, channels;
  const control = createModelControl(root);
  return {
    control,
    evaluate(tracks, now, weight) {
      control.restore();
      if (indexed !== tracks) {
        indexed = tracks;
        channels = tracks.filter(track => track.modelClip);
      }
      mixer.evaluate(channels, now, weight);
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
