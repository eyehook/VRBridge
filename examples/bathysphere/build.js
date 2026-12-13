import {api} from './api.js';
import {bake} from './bake.js';
import {cabin} from './cabin.js';
import {marine} from './marine.js';
import {controls} from './controls.js';
import {water} from './water.js';
import {maxDepth,initialDepth,timeline,driftFrames,bindDepth} from './depth.js';

// Queue geometry first. Attaching animations after grouping keeps resting pivots intact.
const commands=[], tracks=[];
function op(operation,params) {
  const ref='@'+commands.length;
  commands.push({operation,params,ref});
  return ref;
}
function mesh(name,root,position,rotation) {
  const meshId=op('upload',bake(root));
  return op('scene.create',{type:'mesh',meshId,name,position,rotation,
    material:{doubleSided:true,roughness:.91}});
}
function group(label,children,position) {
  return op('group.create',{label,children,position});
}
function track(targetId,property,frames,loop='repeat') {
  tracks.push({targetId,property,loop,keyframes:frames.map(([time,value])=>({time,value}))});
}
function depth(id,property,points) {
  tracks.push({targetId:id,property,loop:'once',keyframes:timeline(points)});
}
const title='Bathysphere • Orpheus';
mesh(title,cabin(),[0,0,0]);
const {needle,rotation}=controls({mesh,op,maxDepth,initialDepth});
depth(needle,'rotation',[0,initialDepth,maxDepth/2,maxDepth].map(d=>[d,rotation(d/maxDepth)]));
const zones=marine({mesh,track,group});
water({mesh,op,depth,group,zones,maxDepth,bindPosition(targetId,keyframes){
  tracks.push({targetId,property:"position",loop:"once",keyframes});
},drift(targetId){
  tracks.push({targetId,property:'position',loop:'once',keyframes:driftFrames()});
}});
op('scene.create',{type:'particleEmitter',name:'Searchlight scatter',position:[-.6,.59,-1.22],
  particles:{capacity:80,emissionRate:18,prewarm:true,lifetime:4,speed:1.45,
    direction:[.18,.13,-1],spread:5,color:'#97e6ff',blending:'additive',appearance:'soft',
    opacity:.026,size:.32,sizeTrack:[{time:0,value:.6},{time:1,value:5}],
    opacityTrack:[{time:0,value:1},{time:1,value:0}]}});
op('scene.setFloorVisibility',{visible:false});
for (const params of tracks) op('animation.create',params);

const existing=await api('scene.list');
if (existing.length) throw Error('Use an empty bridge for installation.');
const ids=new Map(),loops=[],dive=[];
for (const {operation,params,ref} of commands) {
  const resolved=operation==='upload'?params:JSON.parse(JSON.stringify(params),(_,v)=>ids.get(v)??v);
  const result=await api(operation,resolved);
  ids.set(ref,operation==='upload'?result.meshId:result.id);
  if (params.loop==='once') dive.push(result.id);
  if (params.loop==='repeat') loops.push(result.id);
}
await bindDepth(api,dive,await api('pressable.list'));
for (const id of loops) await api('animation.play',{id});
console.log((await api('scene.list')).length,'objects,',(await api('animation.list')).length,'tracks');
