import { readFileSync } from 'node:fs';
import * as T from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';

const font = new FontLoader().parse(JSON.parse(readFileSync(
  new URL(import.meta.resolve('three/examples/fonts/gentilis_bold.typeface.json')), 'utf8'
)));

const brass = 0xc0803d, highlight = 0xffda89, bronze = 0x754223;
const ink = 0x231c1a, enamel = 0x173338, ivory = 0xffe1a1;

function part(group, geometry, color, x, y, z) {
  const piece = new T.Mesh(geometry, new T.MeshBasicMaterial({ color }));
  piece.position.set(x, y, z);
  group.add(piece);
  return piece;
}

function disk(group, x, y, z, radius, thickness, color, segments = 48) {
  const geometry = new T.CylinderGeometry(radius, radius, thickness, segments);
  return part(group, geometry.rotateX(Math.PI / 2), color, x, y, z);
}

function lettering(group, text, x, y, z, width, height, color) {
  const geometry = new T.ShapeGeometry(font.generateShapes(text, 1), 3);
  geometry.center();
  geometry.computeBoundingBox();
  const size = geometry.boundingBox.getSize(new T.Vector3());
  geometry.scale(Math.min(width / size.x, height / size.y), height / size.y, 1);
  part(group, geometry, color, x, y, z);
}

// Coordinates on the instrument face use +Z toward the operator.
const origin = new T.Vector3(0, 1.2, -.46);
const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -.75);
const world = (x, y, z) => new T.Vector3(x, y, z).applyQuaternion(tilt).add(origin).toArray();
const angle = fraction => (1 - 2 * fraction) * T.MathUtils.degToRad(130);
const rotation = fraction => tilt.clone().multiply(
  new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), angle(fraction))
).toArray();

function housing(panel) {
  // Rounded cast-iron deck with a stepped lip.
  for (const [w, h, bottom, top, color] of [
    [.62, .23, -.105, -.017, ink], [.628, .238, -.017, -.01, brass],
    [.625, .235, -.01, -.008, highlight], [.617, .227, -.008, 0, enamel]
  ]) {
    const a = w / 2, b = h / 2, r = .035;
    const outline = new T.Shape();
    outline.moveTo(-a + r, -b);
    outline.lineTo(a - r, -b);
    outline.quadraticCurveTo(a, -b, a, -b + r);
    outline.lineTo(a, b - r);
    outline.quadraticCurveTo(a, b, a - r, b);
    outline.lineTo(-a + r, b);
    outline.quadraticCurveTo(-a, b, -a, b - r);
    outline.lineTo(-a, -b + r);
    outline.quadraticCurveTo(-a, -b, -a + r, -b);
    part(panel, new T.ExtrudeGeometry(outline, {
      bevelEnabled: false, depth: top - bottom, curveSegments: 6
    }), color, 0, 0, bottom);
  }
  for (const x of [-.284, -.116, .116, .284]) {
    for (const y of [-.089, .089]) {
      disk(panel, x, y, .002, .007, .005, brass, 6);
      part(panel, new T.PlaneGeometry(.009, .0016), ink, x, y, .005).rotation.z = x * 9;
    }
  }
  // Upright pipe legs in the deck's tilted coordinate system.
  for (const x of [-.204, .204]) {
    for (const [y, r, h, color] of [
      [.355, .036, .71, bronze], [.675, .05, .035, brass],
      [.621, .041, .012, brass], [.105, .043, .05, brass], [.047, .078, .074, ink]
    ]) {
      const pos = new T.Vector3(x, y, -.54).sub(origin).applyQuaternion(tilt.clone().invert());
      part(panel, new T.CylinderGeometry(r, r, h, 20), color, ...pos.toArray()).rotation.x = .75;
    }
  }
}

function dial(panel, maxDepth) {
  disk(panel, 0, 0, .01, .112, .022, bronze);
  disk(panel, 0, 0, .021, .109, .006, brass);
  disk(panel, 0, 0, .024, .106, .002, highlight);
  disk(panel, 0, 0, .025, .104, .002, ink);
  disk(panel, 0, 0, .026, .098, .002, ivory);
  for (let i = 0; i <= 60; i++) {
    const major = i % 10 === 0;
    const a = angle(i / 60), dx = -Math.sin(a), dy = Math.cos(a);
    const length = major ? .012 : i % 5 ? .004 : .008;
    const radius = .095 - length / 2;
    const color = i >= 50 ? 0xa32b19 : ink;
    part(panel, new T.PlaneGeometry(major ? .003 : .0015, length),
      color, dx * radius, dy * radius, .028).rotation.z = a;
    if (major) {
      lettering(panel, String(Math.round(maxDepth * i / 60)),
        dx * .066, dy * .066, .028, .034, .012, color);
    }
  }
  lettering(panel, 'DEPTH', 0, -.027, .028, .052, .012, ink);
  lettering(panel, 'METRES', 0, -.044, .028, .041, .008, bronze);
  disk(panel, 0, 0, .03, .012, .005, bronze);
  disk(panel, 0, 0, .036, .009, .006, brass);
  disk(panel, 0, 0, .039, .005, .002, highlight);
}

export function controls({ mesh, op, maxDepth }) {
  const panel = new T.Group();
  housing(panel);
  dial(panel, maxDepth);
  function button(label, direction, rim, face) {
    const x = -.204 * direction, y = -.019;
    part(panel, new T.BoxGeometry(.147, .044, .005), brass, x, .071, .003);
    part(panel, new T.PlaneGeometry(.141, .038), ink, x, .071, .006);
    lettering(panel, label, x, .071, .007, .123, .022, ivory);
    disk(panel, x, y, .008, .067, .017, bronze);
    disk(panel, x, y, .017, .065, .005, highlight);
    disk(panel, x, y, .02, .063, .003, brass);
    disk(panel, x, y, .022, .057, .002, ink);

    const cap = new T.Group();
    disk(cap, 0, 0, -.022, .05, .041, rim);
    disk(cap, 0, 0, -.003, .049, .004, highlight);
    disk(cap, 0, 0, -.001, .046, .002, face);
    const arrow = new T.Shape();
    arrow.moveTo(0, .03);
    arrow.lineTo(.029, 0);
    arrow.lineTo(.01, 0);
    arrow.lineTo(.01, -.025);
    arrow.lineTo(-.01, -.025);
    arrow.lineTo(-.01, 0);
    arrow.lineTo(-.029, 0);
    part(cap, new T.ShapeGeometry(arrow), ivory, 0, 0, .001).rotation.z = direction > 0 ? 0 : Math.PI;
    const target = mesh(label + ' plunger', cap, world(x, y, .053), tilt.toArray());
    return op('pressable.create', {
      name: label, target, shape: { type: 'box', dimensions: [.094, .094, .12] },
      offset: [0, 0, -.06], axis: [0, 0, -1], travel: .024, threshold: .014, returnSpeed: .17
    });
  }
  const up = button('ASCEND', 1, 0x164a40, 0x008672);
  const down = button('DESCEND', -1, 0x722317, 0xc23b1f);
  mesh('Engine telegraph and depth dial', panel, origin.toArray(), tilt.toArray());

  const hand = new T.Group();
  const blade = new T.Shape();
  blade.moveTo(0, .092);
  blade.lineTo(.005, 0);
  blade.lineTo(0, -.017);
  blade.lineTo(-.005, 0);
  part(hand, new T.ShapeGeometry(blade), 0xbc210e, 0, 0, 0);
  const needle = mesh('Depth indicator', hand, world(0, 0, .034));
  return { up, down, needle, rotation };
}
