import { BasicShadowMap, DataTexture, ShaderChunk, Matrix4, Vector3 } from 'three';

import { decodeShadow, headerBytes, shadowMatrix } from './shadow-format.js';
import { createResourceCache } from './resource-cache.js';

export function bakedTexture(bytes) {
  const projection = decodeShadow(bytes);
  const size = projection.resolution;
  const rgba = new Uint8Array(size * size * 4);
  // Convert portable UNORM16 into BasicShadowMap's base-256 RGBA depth.
  for (let i = 0; i < size * size; i++) {
    const j = headerBytes + 2 * i;
    const depth = bytes[j] + 256 * bytes[j + 1];
    const packed = Math.floor(depth * 0xffffff / 65535);
    rgba[4*i] = packed >>> 16;
    rgba[4*i+1] = packed >>> 8;
    rgba[4*i+2] = packed;
    rgba[4*i+3] = depth === 65535 ? 255 : 0;
  }
  const texture = new DataTexture(rgba, size, size);
  texture.needsUpdate = true;
  return { texture, projection, matrix: shadowMatrix(projection) };
}

export function createShadowCache() {
  return createResourceCache(async (id, signal) => {
    const response = await fetch('/shadows/' + id, { signal });
    if (!response.ok) throw Error('Shadow asset unavailable.');
    return bakedTexture(new Uint8Array(await response.arrayBuffer()));
  }, asset => asset.texture.dispose());
}

const resolution = { low: 256, medium: 512, high: 1024 };

export function configureShadow(light, config, asset) {
  if (config?.mode === 'baked' && !asset) config = null;
  if (!light.shadow) return;
  const key = JSON.stringify(config);
  if (light.userData.shadowKey === key) return;
  light.userData.shadowKey = key;
  const shadow = light.shadow;
  shadow.dispose();
  shadow.map = null;
  light.castShadow = !!config;
  light.userData.shadowConfig = config;
  if (!config) return;
  if (config.mode === 'baked') {
    const { resolution: size, maxDistance } = asset.projection;
    shadow.autoUpdate = shadow.needsUpdate = false;
    shadow.mapSize.setScalar(size);
    shadow.normalBias = config.normalBias ?? Math.min(0.015, maxDistance / size);
    shadow.bias = config.bias ?? -0.0002;
    shadow.radius = filterRadius(config);
    shadow.matrix.copy(asset.matrix);
    // The cache owns the texture. Light disposal only detaches its binding.
    shadow.map = { texture: asset.texture, dispose() {} };
    return;
  }
  setupCamera(light, shadow, config);
}

// BasicShadowMap leaves radius unused. Encode linear filtering with a negative
// sign and offset the magnitude so zero softness still has a distinct sign.
function filterRadius({ filter = 'linear', softness = 0 }) {
  return (filter === 'linear' ? -1 : 1) * (1 + softness);
}

function setupCamera(light, shadow, config) {
  const { quality, maxDistance: d } = config;
  const size = resolution[quality];
  shadow.radius = filterRadius(config);
  shadow.autoUpdate = false;
  shadow.mapSize.setScalar(size);
  shadow.normalBias = Math.min(0.015, d / size);
  shadow.bias = -0.0002;
  const camera = shadow.camera;
  camera.near = Math.min(0.02, d / 100);
  if (light.isPointLight) {
    camera.far = d;
    // Three normally overwrites the point camera's far plane with the illumination range.
    const update = Object.getPrototypeOf(shadow).updateMatrices;
    shadow.updateMatrices = function (source, face) {
      update.call(this, { matrixWorld: source.matrixWorld, distance: d }, face);
    };
  } else {
    Object.assign(camera, { left: -d, right: d, top: d, bottom: -d, far: 2 * d + camera.near });
  }
  camera.updateProjectionMatrix();
}

// Keep packed depth textures nearest-sampled. Blend visibility after comparing
// depths, otherwise unrelated surfaces can produce phantom blockers.
const directionalFilter = `
float compareDirectional(sampler2D depths, vec2 uv, float depth, vec2 size, bool interpolate) {
  if (!interpolate) return texture2DCompare(depths, uv, depth);
  vec2 pixel = uv * size - 0.5;
  vec2 f = fract(pixel);
  vec2 lo = (floor(pixel) + 0.5) / size;
  vec2 hi = lo + 1.0 / size;
  return mix(
    mix(texture2DCompare(depths, lo, depth), texture2DCompare(depths, vec2(hi.x, lo.y), depth), f.x),
    mix(texture2DCompare(depths, vec2(lo.x, hi.y), depth), texture2DCompare(depths, hi, depth), f.x),
    f.y);
}
`;

const pointFilter = `
float comparePoint(sampler2D depths, vec3 ray, float depth, float size, bool interpolate) {
  if (!interpolate) return texture2DCompare(depths, cubeToUV(ray, 0.5 / size), depth);

  // Work in face coordinates. Reproject neighboring texel centers individually
  // so crossing an edge samples the adjacent face, never an unrelated atlas tile.
  vec3 a = abs(ray);
  vec3 face = ray / max(a.x, max(a.y, a.z));
  vec3 u = vec3(1., 0., 0.);
  vec3 v = vec3(0., 1., 0.);
  if (a.x > a.z && a.x >= a.y) u = vec3(0., 0., 1.);
  else if (a.y > a.z) v = vec3(0., 0., 1.);
  vec2 f = fract(vec2(dot(face, u), dot(face, v)) * (0.5 * size) - 0.5);
  u *= 2.0 / size;
  v *= 2.0 / size;
  vec3 base = face - u * f.x - v * f.y;
  // Use only a rounding tolerance for face selection, without the usual
  // half-texel inset (the rays already target texel centers).
  const float eps = 0.000001;
  return mix(
    mix(texture2DCompare(depths, cubeToUV(base, eps), depth),
        texture2DCompare(depths, cubeToUV(base + u, eps), depth), f.x),
    mix(texture2DCompare(depths, cubeToUV(base + v, eps), depth),
        texture2DCompare(depths, cubeToUV(base + u + v, eps), depth), f.x),
    f.y);
}
`;

let installed = false;
function installFiltering() {
  if (installed) return;
  const sample = 'shadow = texture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z );';
  const source = ShaderChunk.shadowmap_pars_fragment;
  if (!source.includes(sample)) throw Error('Unsupported directional shadow shader.');
  const point = 'shadow = texture2DCompare( shadowMap, cubeToUV( bd3D, texelSize.y ), dp );';
  if (!source.includes(point)) throw Error('Unsupported point shadow shader.');
  // Offset rays before atlas projection so taps can cross cube face boundaries.
  // A face spans two direction units at its center.
  const directionalStart = 'float getShadow(';
  const pointStart = 'float getPointShadow(';
  if (!source.includes(directionalStart) || !source.includes(pointStart)) throw Error('Unsupported shadow filter hooks.');
  ShaderChunk.shadowmap_pars_fragment = source
    .replace(directionalStart, directionalFilter + directionalStart)
    .replace(pointStart, pointFilter + pointStart)
    .replace(point, `
    float softness = abs(shadowRadius) - 1.0;
    shadow = comparePoint(shadowMap, bd3D, dp, shadowMapSize.x, shadowRadius < 0.0);
    if (softness > 0.0) {
      vec3 axis = abs(bd3D.y) < 0.99 ? vec3(0., 1., 0.) : vec3(1., 0., 0.);
      vec3 tangent = normalize(cross(axis, bd3D));
      vec3 bitangent = cross(bd3D, tangent);
      float spacing = 2.0 * softness / shadowMapSize.x;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          if (x != 0 || y != 0) {
            vec3 ray = bd3D + spacing * (float(x) * tangent + float(y) * bitangent);
            shadow += comparePoint(shadowMap, ray, dp, shadowMapSize.x, shadowRadius < 0.0);
          }
        }
      }
      shadow /= 9.0;
    }`).replace(sample, `
    float softness = abs(shadowRadius) - 1.0;
    shadow = compareDirectional(shadowMap, shadowCoord.xy, shadowCoord.z, shadowMapSize, shadowRadius < 0.0);
    if (softness > 0.0) {
      vec2 stepUV = softness / shadowMapSize;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          if (x != 0 || y != 0) {
            shadow += compareDirectional(shadowMap, shadowCoord.xy + vec2(float(x), float(y)) * stepUV, shadowCoord.z, shadowMapSize, shadowRadius < 0.0);
          }
        }
      }
      shadow /= 9.0;
    }`);
  installed = true;
}

// WebGLShadowMap runs after world matrix evaluation, before renderer.info resets.
// Observe that pass once per frame, including both XR eyes.
export function installShadows(renderer, now = () => performance.now()) {
  installFiltering();
  const maps = renderer.shadowMap;
  maps.type = BasicShadowMap;
  const render = maps.render.bind(maps);
  const states = new WeakMap();
  const casters = new Map();
  let generation = 0;
  let revision = 0;
  const stats = { calls: 0, updates: 0, cpuMs: 0 };

  function inspect(mesh) {
    if (!mesh.isMesh || !mesh.castShadow) return;
    let row = casters.get(mesh);
    if (!row) {
      row = { matrix: new Matrix4() };
      casters.set(mesh, row);
    }
    row.seen = generation;
    const version = mesh.instanceMatrix?.version;
    if (row.geometry !== mesh.geometry || row.version !== version || row.count !== mesh.count ||
        row.side !== mesh.material.side || !row.matrix.equals(mesh.matrixWorld)) {
      revision++;
      row.matrix.copy(mesh.matrixWorld);
      row.geometry = mesh.geometry;
      row.version = version;
      row.count = mesh.count;
      row.side = mesh.material.side;
    }
  }

  maps.render = (lights, scene, camera) => {
    stats.calls = stats.updates = stats.cpuMs = 0;
    if (lights.every(light => light.userData.shadowConfig?.mode === 'baked')) {
      if (casters.size) revision++;
      casters.clear();
      return;
    }
    if (lights.some(light => light.userData.shadowConfig?.mode === 'baked'))
      lights = lights.filter(light => light.userData.shadowConfig?.mode !== 'baked');
    const start = now();
    let scanned = false;
    for (const light of lights) {
      const shadow = light.shadow;
      let state = states.get(light);
      if (!state) {
        state = { position: new Vector3(), target: new Vector3(), next: 0 };
        states.set(light, state);
      }
      if (shadow.map && start < state.next) continue;
      if (!scanned) {
        scanned = true;
        generation++;
        scene.traverseVisible(inspect);
        for (const [mesh, row] of casters) {
          if (row.seen !== generation) {
            casters.delete(mesh);
            revision++;
          }
        }
      }
      if (shadow.map && state.revision === revision && state.position.equals(light.position) &&
          (!light.target || state.target.equals(light.target.position))) continue;
      state.revision = revision;
      state.position.copy(light.position);
      if (light.target) state.target.copy(light.target.position);
      state.next = start + 1000 / light.userData.shadowConfig.updateHz;
      shadow.needsUpdate = true;
      stats.updates++;
    }
    if (!stats.updates) return;
    const before = renderer.info.render.calls;
    render(lights, scene, camera);
    stats.calls = renderer.info.render.calls - before;
    stats.cpuMs = now() - start;
  };
  return stats;
}

// A screenshot uses another GL context. Never sample or replace the viewer's cached targets.
export function renderCapture(renderer, scene, camera) {
  const saved = new Map();
  renderer.shadowMap.type = BasicShadowMap;
  try {
    scene.traverseVisible(light => {
      if (!light.isLight || !light.castShadow) return;
      saved.set(light, light.shadow);
      light.shadow = new light.shadow.constructor();
      if (light.userData.shadowConfig.mode === 'baked') {
        const source = saved.get(light);
        const texture = source.map.texture.clone();
        texture.needsUpdate = true;
        light.shadow.copy(source);
        light.shadow.matrix.copy(source.matrix);
        light.shadow.autoUpdate = light.shadow.needsUpdate = false;
        light.shadow.map = { texture, dispose: () => texture.dispose() };
        return;
      }
      setupCamera(light, light.shadow, light.userData.shadowConfig);
      light.shadow.needsUpdate = true;
    });
    renderer.shadowMap.enabled = saved.size > 0;
    renderer.render(scene, camera);
  } finally {
    for (const [light, shadow] of saved) {
      light.shadow.dispose();
      light.shadow = shadow;
    }
  }
}
