import {api} from './api.js';
import {bake} from './bake.js';
import {cabin} from './cabin.js';
import {marine} from './marine.js';
import {controls} from './controls.js';
import {water} from './water.js';
import {maxDepth,initialDepth,timeline,bindDepth,moteChunks} from './depth.js';
import {driftLayers} from './drift.js';

// Queue geometry first. Attaching animations after grouping keeps resting pivots intact.
const commands=[], tracks=[];
function op(operation,params) {
  const ref='@'+commands.length;
  commands.push({operation,params,ref});
  return ref;
}
function mesh(name,root,position,rotation,scale) {
  const meshId=op('upload',bake(root));
  return op('scene.create',{type:'mesh',meshId,name,position,rotation,scale,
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
const cabinChildren=commands.filter(({operation})=>operation==='scene.create').map(({ref})=>ref);
for (const [name,x] of [['Port amber lamp',-.77],['Starboard amber lamp',.77]]) {
  cabinChildren.push(op('scene.create',{type:'light',name,position:[x,1.63,-.72],
    light:{kind:'point',color:'#ffbb6e',intensity:.65,range:1.8}}));
}
const cabinAssembly=group('Bathysphere cabin',cabinChildren,[0,0,0]);
op('parent.set',{parent:{kind:'reference',reference:'player'},children:[cabinAssembly],
  localTransform:{position:[0,0,0]}});
depth(needle,'rotation',[0,initialDepth,maxDepth/2,maxDepth].map(d=>[d,rotation(d/maxDepth)]));
const zones=marine({mesh,track,group});
const dust=water({mesh,depth,group,zones,maxDepth,staticMesh(id,position){
  op('scene.update',{id,position});
}});
const layers=[
  {name:'Sounding drift',position:[0,1.2,0],material:{doubleSided:true,roughness:.91},bytes:bake(dust)},
  ...driftLayers(),
];
for (const {bytes,...layer} of layers) {
  const meshId=op('upload',bytes);
  op('scene.create',{type:'mesh',meshId,...layer});
  moteChunks().forEach((instances,index)=>{
    op('instances.create',{...layer,name:`${layer.name} · depth band ${index+1}`,meshId,instances});
  });
}
op('environment.update',{floorVisible:false});
for (const params of tracks) op('animation.create',params);

const existing=(await api('scene.list')).filter(object=>object.type!=='light');
if (existing.length) throw Error('Use an empty bridge for installation.');
const defaults=(await api('scene.list',{filter:{type:'light'}})).items;
for (const [name,light] of [
  ['Undersea ambient fill',{kind:'hemisphere',skyColor:'#a5d5ec',groundColor:'#345263',intensity:1.65}],
  ['Cool porthole light',{kind:'directional',color:'#72bce1',intensity:2.4,direction:[.2,-.55,1]}],
]) {
  const existingLight=defaults.find(row=>row.light.kind===light.kind);
  if (existingLight) {
    const {kind,...patch}=light;
    await api('scene.update',{id:existingLight.id,name,light:patch});
  } else {
    await api('scene.create',{type:'light',name,light});
  }
}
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
