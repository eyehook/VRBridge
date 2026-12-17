import { Fog, ShaderChunk } from 'three';
import { automaticDistance } from './api-schema.js';

// Three's built-in materials and our point shader share these chunks. Interpolate
// positions, not distances, so even a single large floor quad fades radially.
ShaderChunk.fog_pars_vertex = `
#ifdef USE_FOG
  varying vec3 fogPosition;
#endif`;
ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  fogPosition = mvPosition.xyz;
#endif`;
ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  varying vec3 fogPosition;
  uniform vec3 fogColor;
  uniform float fogNear;
  uniform float fogFar;
#endif`;
ShaderChunk.fog_fragment = `
#ifdef USE_FOG
  float haze = smoothstep(fogNear, fogFar, length(fogPosition));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, haze);
#endif`;

export function createView(scene, desktop, xr) {
  let distance = null;
  let bounds;
  function project(camera, immersive) {
    const far = distance ?? automaticDistance(bounds, immersive);
    if (camera.far === far) return;
    camera.far = far;
    camera.updateProjectionMatrix();
  }
  function refresh() {
    project(desktop, false);
    project(xr, true);
  }
  return {
    setBounds(value) {
      bounds = value;
      refresh();
    },
    setView({ viewDistance = null, fog = null }) {
      distance = viewDistance;
      scene.fog = fog && new Fog(fog.color, fog.startDistance, fog.endDistance);
      refresh();
    },
  };
}
