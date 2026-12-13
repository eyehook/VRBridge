import test from 'node:test';
import assert from 'node:assert/strict';
import {bindDepth, passes, passFrames, timeline, driftFrames, maxDepth, secondsToBottom} from './depth.js';

test('the shared dial spans a full dive in either direction', async () => {
  const buttons=['ASCEND','DESCEND'].map(name=>({id:name,definition:{name}}));
  const control=await bindDepth((op,params)=>{
    assert.equal(op,'control.create');
    return params;
  },['needle','water'],buttons);
  assert.deepEqual(control.inputs.map(i=>i.rate*secondsToBottom),[-maxDepth,maxDepth]);
  assert.deepEqual(timeline([[100,1],[200,2]]).map(k=>k.value),[1,1,2,2]);
  const dust=driftFrames();
  assert.equal(dust.at(-1).time,1);
  assert.ok(dust.every((k,i)=>!i || k.time>dust[i-1].time));
});

test('all swimmers move at particle speed in view and recycle outside the aperture',()=>{
  const crossings=[];
  passes.forEach(({centers},zone)=>centers.forEach((_,index)=>{
    const frames=passFrames(zone,index);
    assert.equal(frames[0].time,0);
    assert.equal(frames.at(-1).time,1);
    for(let j=1;j<frames.length;j++){
      const a=frames[j-1], b=frames[j];
      const y=a.value[1], next=b.value[1];
      assert.ok(a.time<b.time);
      if(a.easing==='step' || y===next){
        assert.ok(Math.min(Math.abs(y),Math.abs(next))>10);
      } else {
        assert.ok(Math.abs((next-y)/(b.time-a.time)-300)<1e-6);
        if(y<=0 && next>=0) crossings.push(a.time*3000-y*10);
      }
    }
  }));
  crossings.sort((a,b)=>a-b);
  for(let i=1;i<crossings.length;i++) assert.ok(crossings[i]-crossings[i-1]<=45);
  assert.ok(crossings.at(-1)>2960);
});
