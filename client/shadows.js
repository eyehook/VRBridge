import { BasicShadowMap, Matrix4, Vector3 } from 'three';

const resolution = { low: 256, medium: 512, high: 1024 };

export function configureShadow(light, config) {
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
  setupCamera(light, shadow, config);
}

function setupCamera(light, shadow, { quality, maxDistance: d }) {
  const size = resolution[quality];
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

// WebGLShadowMap runs after world matrix evaluation, before renderer.info resets.
// Observe that pass once per frame, including both XR eyes.
export function installShadows(renderer, now = () => performance.now()) {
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
    if (!lights.length) {
      if (casters.size) revision++;
      casters.clear();
      return;
    }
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
