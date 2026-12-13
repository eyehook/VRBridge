import { passes, passFrames } from './depth.js';
import * as T from 'three';

// A single opaque water column with slanted sun streaks and edge extinction.
export function water({mesh, op, depth, group, zones, maxDepth, drift, bindPosition}) {
  const plane = new T.PlaneGeometry(52,44,192,96);
  const p = plane.attributes.position, colors = [];
  for (let i=0; i<p.count; i++) {
    const x=p.getX(i), y=p.getY(i), u=x-.34*y;
    const streak = (.5+.5*Math.cos(2*u+Math.sin(1.7*u)))**6;
    const glow = Math.exp(-.004*x*x-.003*(y-8)**2);
    const a = .045+glow*(.48+.35*streak+.08*Math.cos(9*u));
    colors.push(a,a,Math.min(1,a+.1));
  }
  plane.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  const sea = mesh('Pelagic light',new T.Mesh(plane,new T.MeshBasicMaterial()),[0,1.2,-14]);
  const habitat = (id, property, points) => depth(id,property,
    points.map(([d,v])=>[d*maxDepth/3000,v]));
  habitat(sea,'color',[[0,'#55fff2'],[20,'#36e6f5'],[50,'#139dd9'],[200,'#074780'],
    [600,'#032046'],[1000,'#020d21'],[3000,'#01040d']]);

  zones.forEach((ids,zone)=>{
    ids.forEach((child,index)=>{
      const name=passes[zone].label + (index ? ' pass '+(index+1) : '');
      const id=group(name,[child],[0,1.2,0]);
      bindPosition(id,passFrames(zone,index));
    });
  });
  // Repeat identical 12 m bands beyond both edges of the viewing cone.
  // Wrapping the offset then replaces every visible mote with its twin.
  const dust = new T.Group();
  const grain = new T.OctahedronGeometry(1);
  const tint = new T.MeshBasicMaterial({color:0x78abb4});
  for (let j=0;j<95;j++) {
    for (const band of [-1,0,1]) {
      const mote = new T.Mesh(grain,tint);
      mote.scale.setScalar(.004+.003*Math.sin(41*j));
      mote.position.set(3.7*Math.sin(234*j),12*(band+(j*.618034)%1)-6,
        -3.5+1.7*Math.sin(87*j));
      dust.add(mote);
    }
  }
  drift(mesh('Sounding drift',dust,[0,1.2,0]));

  op('scene.create',{type:'particleEmitter',name:'Plankton in the lamp beam',position:[0,4,-3.6],
    particles:{simulationSpace:'world',capacity:600,emissionRate:32,prewarm:true,
      spawnShape:{type:'rectangle',width:7,depth:4},direction:[0,-1,0],spread:12,
      lifetime:{min:10,max:16},speed:{min:.32,max:.55},size:{min:.006,max:.024},
      wind:[.09,0,0],turbulence:{amplitude:.05,frequency:.4},
      opacityTrack:[{time:0,value:0},{time:.2,value:.65},{time:.8,value:.45},{time:1,value:0}]}});
}
