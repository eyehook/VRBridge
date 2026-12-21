// Headless VRBridge evaluation. No WebGL, XR, texture decode or GPU timings.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fixture } from './model-fixture.js';
import { instantiateModel } from '../client/model.js';
import { createTransformEvaluator } from '../client/animation.js';
import { convert } from '../server/glb-import.js';

const rootPose = { position: [0,0,0], rotation: [0,0,0,1], scale: 1 };
const playback = { status: 'playing', anchor: 0, phase: 0, speed: 1 };
function mechanical(path) {
  const evaluator = createTransformEvaluator();
  const track = { playback, loop: 'repeat', duration: 2, easing: 'linear', ...(path ? {
    property: 'position', orientation: { mode:'tangent', forward:[0,0,-1] },
    motion: { mode:'constant-speed', speed:2 }, space:'world',
    path: { points:[[0,0,0],[0,0,-4]], interpolation:'linear', closed:false },
  } : { property:'rotation', axis:[0,1,0], keyframes:[{time:0,value:0},{time:2,value:Math.PI*4}] }) };
  const tracks = [track];
  return { tick: now => evaluator.evaluate(rootPose, tracks, now), dispose() {} };
}

function actor(asset, index) {
  const root = new Group();
  const instance = instantiateModel(asset, root, { release() {} });
  const tracks = asset.animations.slice(0,2).map(({name,duration},clipIndex) => ({
    id: String(clipIndex), modelClip: name, clipIndex, duration, loop:'repeat',
    playback: { ...playback, phase: duration * index / 50 },
  }));
  const skeletons = new Set();
  root.traverse(node => { if (node.skeleton) skeletons.add(node.skeleton); });
  const weight = track => track.weight;
  return {
    tick(now, fraction) {
      tracks[0].weight = 1-fraction;
      tracks[1].weight = fraction;
      instance.evaluate(tracks, now, weight);
      root.updateMatrixWorld();
      for (const skeleton of skeletons) skeleton.update();
    },
    dispose: instance.dispose,
  };
}

function measure(label, create) {
  for (const count of [1,10,25,50]) {
    global.gc?.();
    const heap = process.memoryUsage().heapUsed;
    const begin = performance.now();
    const actors = Array.from({ length:count }, (_,i) => create(i));
    for (const actor of actors) actor.tick(0,0);
    const spawnMs = performance.now()-begin;
    const samples = [];
    for (let frame=0;frame<330;frame++) {
      const t = performance.now();
      for (const actor of actors) actor.tick(frame*1000/90,(frame%90)/90);
      if (frame>=60) samples.push(performance.now()-t);
    }
    samples.sort((a,b)=>a-b);
    global.gc?.();
    const heapDelta = process.memoryUsage().heapUsed - heap;
    const end = performance.now();
    for (const actor of actors) actor.dispose();
    console.log(JSON.stringify({ label,count,spawnMs,p50:samples[135],p95:samples[256],
      heapDelta,releaseMs:performance.now()-end }));
  }
}

async function bench(bytes, label) {
  const summary = await convert(Buffer.from(bytes), undefined, true);
  assert.ok(summary.clips.length >= 2);
  const start = performance.now();
  const asset = await new GLTFLoader().parseAsync(bytes, '');
  console.log(label, bytes.byteLength, 'bytes, parse ms', performance.now()-start);
  measure(label, index => actor(asset,index));
}
measure('rotation', () => mechanical(false));
measure('path', () => mechanical(true));
await bench(await fixture(),'skin');
for (const file of process.argv.slice(2)) {
  const data = await readFile(file);
  await bench(data.buffer.slice(data.byteOffset,data.byteOffset+data.length),file);
}
