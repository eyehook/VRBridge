export const maxDepth = 3000, initialDepth = maxDepth / 150, secondsToBottom = 240;
export const driftBandHeight = 12;

export function timeline(points) {
  const frames = points.map(([depth,value]) => ({time:depth/maxDepth,value}));
  if (frames[0].time > 0) frames.unshift({time:0,value:frames[0].value});
  if (frames.at(-1).time < 1) frames.push({time:1,value:frames.at(-1).value});
  return frames;
}

// The next band exactly repeats the visible geometry at a wrap.
export function driftFrames() {
  const frames = [];
  for (let i=0; i<25; i++) {
    frames.push({time:i/25,value:[0,0,0]},
      {time:(i+1)/25-(i===24 ? 0 : 1e-7),value:[0,driftBandHeight,0],easing:'step'});
  }
  return frames;
}

export function bindDepth(api, tracks, buttons) {
  const rate = maxDepth / secondsToBottom;
  const input = (name,rate) => ({pressable:buttons.find(b=>b.definition.name===name).id,rate});
  return api('control.create',{
    name:'Depth in meters', min:0, max:maxDepth, initial:initialDepth,
    inputs:[input('ASCEND',-rate),input('DESCEND',rate)], tracks,
  });
}

// Depth at which each swimmer crosses its normal swimming height. Stagger
// arrivals within a habitat, including on either side of habitat transitions.
export const passes = [
  { label:'Reef', centers:[12,36,50,18,23,28], end:50 },
  { label:'Shelf', centers:[65,145,105,185], end:200 },
  { label:'Twilight', centers:[212,300,388,256,344], end:1040 },
  { label:'Midnight', centers:[1010,1105,1073,1167,1041,1136,1199], end:3100 },
];

export function passFrames(zone, index) {
  const {centers,end} = passes[zone];
  const frames = [];
  const add = (d,y,easing='linear') => frames.push({time:d/3000,value:[0,y,0],easing});
  // Same 0.1 world meters per dial meter as the particle bands. Recycle
  // beyond the aperture with a step, never interpolating across the window.
  for (let center=centers[index]; center<=end; center+=220) {
    const start = Math.max(0,center-110);
    const finish = Math.min(3000,center+110);
    if (!frames.length && start>0) add(0,-11);
    add(start,(start-center)/10);
    const stop = finish===3000 ? finish : finish-.001;
    add(stop,(stop-center)/10,'step');
    if (finish===3000) break;
  }
  if (frames.at(-1).time<1) add(3000,11);
  return frames;
}
