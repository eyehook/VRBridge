export const maxDepth = 3000, initialDepth = maxDepth / 150, secondsToBottom = 240;
export const driftBandHeight = 12;
export const depthScale = 0.1;
export const playerPosition = { atMin: [0, 0, 0], atMax: [0, -maxDepth * depthScale, 0] };
export const waterColumn = { position: [0, 1.2 - maxDepth * depthScale / 2, -14], scale: [1, 8, 1] };

export function timeline(points) {
  const frames = points.map(([depth,value]) => ({time:depth/maxDepth,value}));
  if (frames[0].time > 0) frames.unshift({time:0,value:frames[0].value});
  if (frames.at(-1).time < 1) frames.push({time:1,value:frames.at(-1).value});
  return frames;
}

export function moteChunks() {
  const tileHeight = driftBandHeight * 3;
  const chunks = [];
  for (let y = -tileHeight; y > playerPosition.atMax[1] - tileHeight / 2; y -= tileHeight) {
    if ((chunks.at(-1)?.length ?? 2) === 2) chunks.push([]);
    chunks.at(-1).push({ position: [0, y, 0] });
  }
  return chunks;
}

export function bindDepth(api, tracks, buttons) {
  const rate = maxDepth / secondsToBottom;
  const input = (name,rate) => ({pressable:buttons.find(b=>b.definition.name===name).id,rate});
  return api('control.create',{
    name:'Depth in meters', min:0, max:maxDepth, initial:initialDepth,
    inputs:[input('ASCEND',-rate),input('DESCEND',rate)], tracks, playerPosition,
  });
}

// Each swimmer keeps its local swimming animation around a fixed world depth.
export const habitats = [
  { label:'Reef', depths:[12,36,50,18,23,28] },
  { label:'Shelf', depths:[65,145,105,185] },
  { label:'Twilight', depths:[212,500,870,340,680] },
  { label:'Midnight', depths:[1110,1350,1600,1900,2220,2550,2890] },
];

export function habitatPosition(zone, index) {
  return [0, 1.2 - habitats[zone].depths[index] * depthScale, 0];
}
