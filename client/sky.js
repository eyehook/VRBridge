import { BackSide, Color, Mesh, RepeatWrapping, ShaderMaterial, SphereGeometry } from 'three';

export function createSky(scene, textures) {
  const uniforms = {
    horizon: { value: new Color() },
    overhead: { value: new Color() },
    panorama: { value: null },
    usePanorama: { value: false },
    yaw: { value: 0 },
  };
  const material = new ShaderMaterial({
    uniforms,
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `
      varying vec3 worldDirection;

      void main() {
        worldDirection = position;
        // Use the eye's rotation and projection, keeping the sky at infinite distance.
        vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = clip.xyww;
      }
    `,
    fragmentShader: `
      uniform vec3 horizon;
      uniform vec3 overhead;
      uniform sampler2D panorama;
      uniform bool usePanorama;
      uniform float yaw;
      varying vec3 worldDirection;

      void main() {
        vec3 direction = normalize(worldDirection);
        if (usePanorama) {
          vec2 uv = vec2(
            0.5 + (atan(direction.x, -direction.z) + yaw) / 6.28318530718,
            0.5 + asin(clamp(direction.y, -1.0, 1.0)) / 3.14159265359
          );
          vec2 dx = dFdx(uv);
          vec2 dy = dFdy(uv);
          // Keep mip selection continuous across the longitude seam.
          dx.x -= round(dx.x);
          dy.x -= round(dy.x);
          gl_FragColor = vec4(textureGrad(panorama, uv, dx, dy).rgb, 1.0);
        } else {
          gl_FragColor = vec4(mix(horizon, overhead, max(direction.y, 0.0)), 1.0);
        }
        #include <colorspace_fragment>
      }
    `,
  });
  const dome = new Mesh(new SphereGeometry(1, 32, 16), material);
  dome.visible = false;
  dome.frustumCulled = false;
  dome.renderOrder = -Infinity;
  scene.add(dome);
  scene.background = new Color('#bacbd8');

  let textureId;
  let asset;

  return async function setSky(sky, signal) {
    const nextId = sky?.textureId;
    if (nextId !== textureId) {
      const nextAsset = nextId ? textures.acquire(nextId) : undefined;
      let map;
      try {
        const source = await nextAsset?.ready;
        signal?.throwIfAborted();
        if (source) {
          map = source.clone();
          map.wrapS = RepeatWrapping;
        }
      } catch (error) {
        nextAsset?.release();
        throw error;
      }
      uniforms.panorama.value?.dispose();
      asset?.release();
      uniforms.panorama.value = map ?? null;
      asset = nextAsset;
      textureId = nextId;
    }

    dome.visible = sky !== null;
    uniforms.usePanorama.value = Boolean(nextId);
    if (nextId) {
      uniforms.yaw.value = (sky.yaw ?? 0) * Math.PI / 180;
    } else if (sky) {
      uniforms.horizon.value.set(sky.horizon);
      uniforms.overhead.value.set(sky.overhead);
    }
  };
}
