import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { TeapotGeometry } from 'three/addons/geometries/TeapotGeometry.js';

export const primitive = {
  box: g => new THREE.BoxGeometry(g.width, g.height, g.depth),
  sphere: g => new THREE.SphereGeometry(g.radius, 24, 16),
  cylinder: g => new THREE.CylinderGeometry(g.radiusTop, g.radiusBottom, g.height, 24),
  cone: g => new THREE.ConeGeometry(g.radius, g.height, g.radialSegments ?? 24),
  plane: g => new THREE.PlaneGeometry(g.width, g.height),
  circle: g => new THREE.CircleGeometry(g.radius, g.segments),
  ring: g => new THREE.RingGeometry(g.innerRadius, g.outerRadius, g.segments),
  capsule: g => new THREE.CapsuleGeometry(g.radius, g.height, g.capSegments, g.radialSegments),
  torus: g => new THREE.TorusGeometry(g.radius, g.tube, g.radialSegments, g.tubularSegments),
  torusKnot: g => new THREE.TorusKnotGeometry(g.radius, g.tube, g.tubularSegments, g.radialSegments),
  tetrahedron: g => new THREE.TetrahedronGeometry(g.radius, g.detail),
  octahedron: g => new THREE.OctahedronGeometry(g.radius, g.detail),
  dodecahedron: g => new THREE.DodecahedronGeometry(g.radius, g.detail),
  icosahedron: g => new THREE.IcosahedronGeometry(g.radius, g.detail),
  roundedBox: g => new RoundedBoxGeometry(g.width, g.height, g.depth, g.segments, g.radius),
  teapot: g => new TeapotGeometry(g.size, g.segments),
};
