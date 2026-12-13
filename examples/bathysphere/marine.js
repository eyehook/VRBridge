import * as T from 'three';

const tau = 2 * Math.PI;
const origin = [0, 0, 0];
const sphere = new T.SphereGeometry(1, 8, 6);
// Bake overhead light into rounded surfaces for the unlit exterior.
const light = [];
for (let i = 0; i < sphere.attributes.normal.count; i++) {
  const value = .73 + .27*sphere.attributes.normal.getY(i);
  light.push(value, value, value);
}
sphere.setAttribute('color', new T.Float32BufferAttribute(light, 3));
const bead = new T.OctahedronGeometry(1);

function part(parent, geometry, color, position = origin, scale = [1, 1, 1]) {
  const item = new T.Mesh(geometry, new T.MeshBasicMaterial({ color }));
  item.position.set(...position);
  item.scale.set(...scale);
  parent.add(item);
  return item;
}

function facet(parent, color, ...points) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(points.flat(), 3));
  part(parent, geometry, color);
}

function filament(parent, color, radius, points) {
  const path = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)));
  part(parent, new T.TubeGeometry(path, 8, radius, 4), color);
}

function cycle(seconds, count, sample) {
  return Array.from({ length: count + 1 }, (_, i) =>
    [seconds * i / count, sample(tau * (i % count) / count)]);
}

function turn(yaw, pitch = 0, bank = 0) {
  return new T.Quaternion().setFromEuler(new T.Euler(bank, yaw, pitch, 'YZX')).toArray();
}

function fish(body, tail, [back, side, accent], angler = false) {
  const h = angler ? .34 : .19;
  part(body, sphere, side, [.08, 0, 0], [.45, h, h * .68]);
  part(body, sphere, back, [.05, h * .34, 0], [.44, h * .73, h * .65]);
  part(body, sphere, side, [-.28, 0, 0], [.24, h * .47, h * .39]);
  facet(body, back, [-.32, .08, 0], [-.18, h + .16, 0], [.15, h * .8, 0]);
  for (const s of [-1, 1]) {
    facet(tail, accent, [.07, 0, 0], [-.26, .24 * s, 0], [-.13, 0, 0]);
    const z = s * h;
    part(body, sphere, accent, [.32, .048, z * .58], [.059, .059, .024]);
    part(body, sphere, 0x07182b, [.33, .05, z * .64], [.038, .038, .02]);
    facet(body, back, [.11, -.01, z * .68], [-.18, -.16, z], [.01, -.08, z * .64]);
    if (!angler) {
      part(body, sphere, accent, [-.06, .019, z * .63], [.29, .016, .025]);
      continue;
    }
    for (let i = 0; i < 6; i++) {
      part(body, bead, 0x4aefce, [-.32 + i * .09, -.06, z * (.37 + i * .061)], [.017, .017, .017]);
    }
    facet(body, 0x080819, [.19,-.12,z*.62], [.55,.05,z*.31], [.48,-.23,z*.44]);
    for (let i = 0; i < 5; i++) {
      const x = .29 + i * .05;
      const y = -.15 - i * .013;
      const d = z * (.6 - i * .034);
      facet(body, 0x9dbbd6, [x,y,d], [x+.024,y,d], [x-.02,y+.06+i*.018,d]);
    }
  }
  if (angler) {
    filament(body, 0x435189, .014, [[0,.32,0],[.2,.59,0],[.56,.54,0],[.64,.33,0]]);
    part(body, sphere, 0x65ffee, [.64,.33,0], [.076,.09,.076]);
    part(body, sphere, 0xfaffff, [.67,.32,.035], [.048,.065,.043]);
  }
}

export function marine({ mesh, track, group }) {
  const zones = [[], [], [], []];
  // Model noses point along +X. Follow the tangent around each circuit,
  // including the distant return leg, with a shallow climb and a bank.
  function swim(zone, id, period, phase, y, z, radius, approach, roll = .15) {
    zones[zone].push(id);
    const angle = t => t + phase + .13 * Math.sin(t + phase * 2);
    track(id, 'position', cycle(period, 48, t => {
      const a = angle(t);
      return [radius * Math.sin(a), y + .32 * Math.sin(2*a + phase), z + approach * Math.cos(a)];
    }));
    track(id, 'rotation', cycle(period, 48, t => {
      const a = angle(t);
      const x = radius * Math.cos(a), d = approach * Math.sin(a);
      return turn(Math.atan2(d, x), Math.atan2(.64 * Math.cos(2*a + phase), Math.hypot(x,d)), roll * Math.sin(a + phase));
    }));
  }

  const gold = [0x116881, 0x9de5d0, 0xffba3e];
  const tuna = [0x153565, 0x669cb5, 0x9fddde];
  const abyss = [0x182441, 0x34345d, 0x96feca];
  // Bake each distant shoal together. Only nearby individuals need joints.
  for (let i = 0; i < 3; i++) {
    const shoal = new T.Group();
    for (let j = 0; j < 9; j++) {
      const body = new T.Group(), tail = new T.Group();
      fish(body, tail, i === 1 ? tuna : gold);
      tail.position.x = -.48;
      body.add(tail);
      body.scale.setScalar(.22 + .09 * Math.sin(j * 8 + i));
      body.position.set((j % 3 - 1)*.62 + .23*Math.sin(j), (Math.floor(j/3)-1)*.38 + .14*Math.cos(j*4), .43*Math.sin(j*5));
      body.rotation.z = .13*Math.sin(j);
      shoal.add(body);
    }
    swim(0, mesh('Shoal ' + i, shoal, origin), 22 + 3*i, [0,3.4,5.61][i], [2.37,.64,1.25][i], -6.3, 4.2, 1.35);
  }

  function swimmer(zone, name, colors, size, beat, ...path) {
    const body = new T.Group(), tail = new T.Group();
    fish(body, tail, colors, zone === 3);
    body.scale.setScalar(size);
    tail.scale.setScalar(size);
    const fin = mesh(name + ' fluke', tail, [-.48*size,0,0]);
    track(fin, 'rotation', cycle(beat, 10, a => turn(.56*Math.sin(a + size*7))));
    swim(zone, group(name, [mesh(name + ' body', body, origin), fin], origin), ...path);
  }
  for (let i = 0; i < 3; i++) {
    swimmer(0, 'Sunfish ' + i, gold, [.47,.33,.39][i], .52+i*.047, 17+i*.18, -.24+i*.19, [.93,1.32,.62][i], -4.8, 3.4, 1.55);
  }
  swimmer(1, 'Bonito', tuna, 1.15, .89, 17, 3.14, 2.26, -5.2, 4.6, 2.1);
  swimmer(1, 'Bluefin', tuna, 1.44, .94, 24, .82, .38, -5.3, 4.3, 2.4);
  swimmer(3, 'Lantern', abyss, 1.28, 1.65, 38, .16, 1.32, -4.82, 3.1, 1.88);
  swimmer(3, 'Black devil', abyss, .91, 1.77, 32, 3.8, 2.08, -6.22, 4.3, 1.39);

  for (let i = 0; i < 2; i++) {
    const name = 'Eagle ray ' + i;
    const body = new T.Group();
    part(body, sphere, 0x7bafbd, [0,-.05,0], [.84,.18,.36]);
    part(body, sphere, 0x194571, origin, [.87,.17,.38]);
    filament(body, 0x184266, .024, [[-.69,0,0],[-1.2,0,0],[-1.8,-.1,.18],[-2.32,-.3,.2]]);
    const ids = [mesh(name + ' mantle', body, origin)];
    for (const s of [-1,1]) {
      const wing = new T.Group();
      const tip = [-.57,.24,s*1.46], front = [.66,0,0], rear = [-.7,0,0];
      const ridge = [.02,.13,s*.56];
      facet(wing, 0x2a6389, front, rear, ridge);
      facet(wing, 0x25527a, ridge, tip, front);
      facet(wing, 0x163a60, ridge, tip, rear);
      const id = mesh(name + ' wing ' + s, wing, [0,0,.21*s]);
      ids.push(id);
      track(id, 'rotation', cycle(3.65+i*.66, 16, a => turn(0,0,s*.52*Math.sin(a+i))));
    }
    swim(1, group(name, ids, origin), 31+i*9, i ? 3.63 : -.23, 1.38+i, -5.6, 4, 2.35, .64);
  }

  // Contraction narrows and lifts the bell. Tendrils sway from its rim.
  for (let i = 0; i < 7; i++) {
    const zone = i < 5 ? 2 : 3;
    const name = 'Medusa ' + i;
    const bell = new T.Group(), arms = new T.Group();
    const rim = zone === 2 ? 0x91ddff : 0x66ffd2;
    const violet = zone === 2 ? 0x6254a3 : 0x132a48;
    const size = [.84,1.22,.56,.69,.48,.42,.61][i];
    part(bell, new T.SphereGeometry(1,16,7,0,tau,0,Math.PI/2), violet, origin, [.39,.31,.39]);
    part(bell, new T.TorusGeometry(.38,.024,5,24), rim).rotation.x = Math.PI/2;
    for (let j = 0; j < 8; j++) {
      const a = j*tau/8;
      const radial = (r,y) => [r*Math.cos(a), y, r*Math.sin(a)];
      filament(bell, rim, .009, [radial(.39,0),radial(.34,.16),radial(.2,.27),radial(0,.31)]);
      part(bell, sphere, violet, radial(.29,0), [.113,.084,.113]);
      const length = .68 + .44*Math.cos(7*j);
      filament(arms, j%2 ? violet : rim, j%2 ? .025 : .01,
        [radial(.24,0),radial(.18,-length*.36),radial(.27,-length*.7),radial(.16,-length)]);
    }
    bell.scale.setScalar(size);
    arms.scale.setScalar(size);
    const top = mesh(name + ' bell', bell, origin);
    const skirt = mesh(name + ' arms', arms, origin);
    const id = group(name, [top, skirt], origin);
    zones[zone].push(id);
    const beat = 2.6+i*.29;
    track(top, 'scale', cycle(beat, 12, a => {
      const contraction = Math.sin(a+i)*.14;
      return [1-contraction,1+contraction,1-contraction];
    }));
    track(skirt, 'rotation', cycle(beat*1.6, 12, a => turn(0,.21*Math.sin(a+i))));
    track(id, 'position', cycle(beat*9, 96, a => [
      [-1.6,.5,2.3,-3,1.65,-2.2,2.35][i]+.63*Math.sin(a+i),
      [2.1,1.4,.5,.74,3,.72,2.6][i]+.71*Math.cos(a+i)+.07*Math.sin(9*a+i),
      [-4.1,-3.5,-5.3,-7,-6,-6.3,-5.3][i]+.61*Math.cos(2*a+i)
    ]));
  }
  for (let i = 0; i < 3; i++) {
    const lights = new T.Group();
    for (let j = 0; j < 21; j++) {
      const r = .01+.008*Math.sin(j*3.7);
      part(lights, bead, j%4 ? 0x257987 : 0x5effe1,
        [j*.18-1.8,Math.sin(j*7)*.46,Math.sin(j*4)], [r,r,r]);
    }
    swim(3, mesh('Drifting lights ' + i, lights, origin), 46+i*7, i*2.7, i*1.56-.22, -7, 4, .87);
  }
  return zones;
}
