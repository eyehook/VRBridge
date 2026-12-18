import * as THREE from 'three';
import { OperationError } from './operations.js';
import { burstIssue, maxLifetimeKeys } from './particle-schema.js';

const stride = 14;
const maxBirthGap = 0.25;
const maxBirthsPerFrame = 2048;
const pointRanges = new WeakMap();

const vertexShader = `
#include <fog_pars_vertex>
attribute vec3 velocity;
attribute vec4 birth;
attribute vec4 tint;
uniform float clock;
uniform bool worldSpace;
uniform float localScale;
uniform float viewportHeight;
uniform vec2 pointRange;
uniform vec3 gravity;
uniform vec3 wind;
uniform float drag;
uniform vec2 turbulence;
uniform vec2 sizeKeys[${maxLifetimeKeys}];
uniform vec2 opacityKeys[${maxLifetimeKeys}];
uniform vec4 colorKeys[${maxLifetimeKeys}];
varying vec4 particleTint;

float scalarTrack(vec2 keys[${maxLifetimeKeys}], float t) {
  vec2 previous = keys[0];
  for (int i = 1; i < ${maxLifetimeKeys}; i++) {
    vec2 next = keys[i];
    if (t <= next.x) {
      return mix(previous.y, next.y, clamp((t - previous.x) / max(next.x - previous.x, 1e-8), 0., 1.));
    }
    previous = next;
  }
  return previous.y;
}

vec3 colorTrack(float t) {
  vec4 previous = colorKeys[0];
  for (int i = 1; i < ${maxLifetimeKeys}; i++) {
    vec4 next = colorKeys[i];
    if (t <= next.x) {
      return mix(previous.yzw, next.yzw, clamp((t - previous.x) / max(next.x - previous.x, 1e-8), 0., 1.));
    }
    previous = next;
  }
  return previous.yzw;
}

void main() {
  float age = clock - birth.x;
  if (birth.y <= 0. || age < 0. || age >= birth.y) {
    gl_Position = vec4(2., 2., 2., 1.);
    gl_PointSize = 1.;
    particleTint = vec4(0.);
    return;
  }
  float t = age / birth.y;
  vec3 p = position;
  float q = age * drag;
  float velocityTime;
  float accelerationTime;
  if (q < .05) {
    // Series avoid cancellation as drag approaches zero.
    velocityTime = age * (1. - q * (.5 - q * (1./6. - q / 24.)));
    accelerationTime = age * age * (.5 - q * (1./6. - q * (1./24. - q / 120.)));
  } else {
    velocityTime = (1. - exp(-q)) / drag;
    accelerationTime = (age - velocityTime) / drag;
  }
  p += velocity * velocityTime + (gravity + drag * wind) * accelerationTime;
  if (turbulence.x > 0.) {
    vec3 phase = birth.w + position.zxy * .17 + vec3(0., 2.1, 4.2);
    vec3 drift = age * (6.2831853 * turbulence.y) * vec3(1., .71, 1.31);
    p += turbulence.x * (sin(phase + drift) - sin(phase));
  }
  vec4 mvPosition = (worldSpace ? viewMatrix : modelViewMatrix) * vec4(p, 1.);
  #include <fog_vertex>
  float diameter = birth.z * scalarTrack(sizeKeys, t) * (worldSpace ? 1. : localScale);
  float pixels = diameter * viewportHeight * projectionMatrix[1][1] / (2. * max(.001, -mvPosition.z));
  gl_PointSize = clamp(pixels, pointRange.x, pointRange.y);
  gl_Position = projectionMatrix * mvPosition;
  particleTint = vec4(tint.rgb * colorTrack(t), tint.a * scalarTrack(opacityKeys, t));
  if (diameter <= 0.) particleTint.a = 0.;
}
`;

const fragmentShader = `
#include <fog_pars_fragment>
uniform bool additive;
uniform bool soft;
varying vec4 particleTint;
void main() {
  float radius = length(gl_PointCoord - .5) * 2.;
  if (radius >= 1.) discard;
  float alpha = particleTint.a * (soft ? 1. - smoothstep(0., 1., radius) : 1.);
  if (alpha <= 0.) discard;
  gl_FragColor = vec4(particleTint.rgb, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    float haze = smoothstep(fogNear, fogFar, length(fogPosition));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, additive ? vec3(0.) : fogColor, haze);
  #endif
}
`;

const low = value => value.min ?? value;
const high = value => value.max ?? value;
const lerp = THREE.MathUtils.lerp;
const vec2 = () => new THREE.Vector2();
const vec4 = () => new THREE.Vector4();

export function createParticleRenderer(anchor) {
  const uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), additive: { value: false },
    clock: { value: 0 }, worldSpace: { value: false }, localScale: { value: 1 },
    viewportHeight: { value: 1 }, pointRange: { value: new THREE.Vector2(1, 1) },
    gravity: { value: new THREE.Vector3() }, wind: { value: new THREE.Vector3() },
    drag: { value: 0 }, turbulence: { value: vec2() }, soft: { value: false },
    sizeKeys: { value: Array.from({ length: maxLifetimeKeys }, vec2) },
    opacityKeys: { value: Array.from({ length: maxLifetimeKeys }, vec2) },
    colorKeys: { value: Array.from({ length: maxLifetimeKeys }, vec4) },
  };
  const material = new THREE.ShaderMaterial({ fog: true, uniforms, vertexShader, fragmentShader, transparent: true });
  const points = new THREE.Points(new THREE.BufferGeometry(), material);
  points.frustumCulled = false;
  points.visible = false;
  anchor.add(points);
  const viewport = new THREE.Vector4();
  let pointRange;
  points.onBeforeRender = (renderer, scene, camera) => {
    const gl = renderer.getContext();
    pointRange = pointRanges.get(gl);
    if (!pointRange) {
      pointRange = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
      pointRanges.set(gl, pointRange);
    }
    uniforms.pointRange.value.fromArray(pointRange);
    uniforms.viewportHeight.value = camera.viewport?.w ?? renderer.getCurrentViewport(viewport).w;
    material.uniformsNeedUpdate = true;
  };

  const axis = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const bitangent = new THREE.Vector3();
  const burstAxis = new THREE.Vector3();
  const burstRotation = new THREE.Quaternion();
  const spawn = new THREE.Vector3();
  const position = new THREE.Vector3();
  const velocity = new THREE.Vector3();
  const inherited = new THREE.Vector3();
  const linear = new THREE.Matrix3();
  const previous = new THREE.Matrix4();
  const colorLow = new THREE.Color();
  const colorHigh = new THREE.Color();
  const trackColor = new THREE.Color();

  let config, buffer, capacity, paused = false, revision = 0;
  let clock, carry, cursor, used, skipped, lastFrame, lastDeath, warming, history, wasEmitting, randomState;
  let expiry, lastBurst;
  let dirtyStart = Infinity;
  let dirtyEnd = 0;
  let wrote = false;

  function random() {
    randomState = (randomState + 0x6d2b79f5) >>> 0;
    let n = Math.imul(randomState ^ randomState >>> 15, randomState | 1);
    n ^= n + Math.imul(n ^ n >>> 7, n | 61);
    return ((n ^ n >>> 14) >>> 0) / 4294967296;
  }

  const sample = value => lerp(low(value), high(value), random());

  function clear(prewarm) {
    clock = carry = cursor = used = skipped = 0;
    lastFrame = undefined;
    lastDeath = -Infinity;
    history = wasEmitting = false;
    warming = prewarm;
    randomState = config.seed;
    lastBurst = undefined;
    expiry?.fill(-Infinity);
    buffer.array.fill(0);
    dirtyStart = 0;
    dirtyEnd = buffer.array.length;
    wrote = false;
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, buffer.array.length);
    buffer.needsUpdate = true;
    points.geometry.setDrawRange(0, 0);
    points.visible = false;
  }

  function allocate() {
    points.geometry.dispose();
    points.geometry = new THREE.BufferGeometry();
    capacity = config.capacity;
    // World slots are leaves of a compact minimum-expiry tree. A full pool
    // costs one comparison, and a fragmented pool needs at most 16 levels.
    expiry = config.simulationSpace === 'world' ? new Float64Array(2 * capacity) : null;
    buffer = new THREE.InterleavedBuffer(new Float32Array(capacity * stride), stride)
      .setUsage(THREE.DynamicDrawUsage);
    points.geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
    points.geometry.setAttribute('velocity', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
    points.geometry.setAttribute('birth', new THREE.InterleavedBufferAttribute(buffer, 4, 6));
    points.geometry.setAttribute('tint', new THREE.InterleavedBufferAttribute(buffer, 4, 10));
    buffer.onUpload(() => {
      dirtyStart = Infinity;
      dirtyEnd = 0;
      buffer.clearUpdateRanges();
    });
    clear(config.enabled && config.prewarm);
  }

  function updateTrack(uniform, keys, color) {
    for (let i = 0; i < maxLifetimeKeys; i++) {
      const key = keys[i] ?? keys.at(-1);
      const time = keys[i]?.time ?? (i ? 1 : 0);
      if (color) {
        trackColor.set(key?.value ?? '#ffffff');
        uniform.value[i].set(time, trackColor.r, trackColor.g, trackColor.b);
      } else uniform.value[i].set(time, key?.value ?? 1);
    }
  }

  function configure(next) {
    if (next === config) return;
    const old = config;
    config = next;
    if (old?.capacity !== config.capacity || old.simulationSpace !== config.simulationSpace) allocate();
    else if (old.seed !== config.seed) randomState = config.seed;
    if (!config.enabled) {
      carry = 0;
      warming = false;
    }
    axis.fromArray(config.direction).normalize();
    tangent.set(Math.abs(axis.x) < .9 ? 1 : 0, Math.abs(axis.x) < .9 ? 0 : 1, 0).cross(axis).normalize();
    bitangent.crossVectors(axis, tangent);
    colorLow.set(low(config.color));
    colorHigh.set(high(config.color));
    uniforms.worldSpace.value = config.simulationSpace === 'world';
    uniforms.gravity.value.fromArray(config.gravity);
    uniforms.wind.value.fromArray(config.wind);
    uniforms.drag.value = config.drag;
    uniforms.turbulence.value.set(config.turbulence.amplitude, config.turbulence.frequency);
    uniforms.soft.value = config.appearance === 'soft';
    updateTrack(uniforms.sizeKeys, config.sizeTrack);
    updateTrack(uniforms.opacityKeys, config.opacityTrack);
    updateTrack(uniforms.colorKeys, config.colorTrack, true);
    uniforms.additive.value = config.blending === 'additive';
    material.blending = uniforms.additive.value ? THREE.AdditiveBlending : THREE.NormalBlending;
    material.depthTest = config.depthTest;
    material.depthWrite = config.depthWrite;
  }

  function sampleSpawn() {
    const shape = config.spawnShape;
    spawn.set(0, 0, 0);
    if (shape.type === 'disk') {
      const angle = random() * 2 * Math.PI;
      const radius = Math.sqrt(random()) * shape.radius;
      spawn.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
    } else if (shape.type === 'rectangle' || shape.type === 'box') {
      spawn.x = (random() - .5) * shape.width;
      spawn.z = (random() - .5) * shape.depth;
      if (shape.type === 'box') spawn.y = (random() - .5) * shape.height;
    }
  }

  function recordExpiry(slot, death) {
    let i = capacity + slot;
    expiry[i] = death;
    while (i > 1) {
      i >>= 1;
      const next = Math.min(expiry[2 * i], expiry[2 * i + 1]);
      if (expiry[i] === next) break;
      expiry[i] = next;
    }
  }

  function birth(time, lifetime, matrix, inverseDelta, origin, rotation) {
    const records = buffer.array;
    let offset;
    // Bound CPU work per birth. Expired holes outside this probe window can be reused by later births.
    for (let probe = 0; probe < Math.min(8, capacity); probe++) {
      const candidate = cursor * stride;
      cursor = (cursor + 1) % capacity;
      if (!records[candidate + 7] || records[candidate + 6] + records[candidate + 7] <= time) {
        offset = candidate;
        break;
      }
    }
    if (offset === undefined && origin && expiry[1] <= time) {
      let i = 1;
      while (i < capacity) {
        i *= 2;
        if (expiry[i] > time) i++;
      }
      offset = (i - capacity) * stride;
    }
    if (offset === undefined) {
      skipped = Math.min(Number.MAX_SAFE_INTEGER, skipped + 1);
      return;
    }
    sampleSpawn();
    position.copy(spawn);
    const cosine = lerp(Math.cos(config.spread * Math.PI / 180), 1, random());
    const sine = Math.sqrt(Math.max(0, 1 - cosine * cosine));
    const angle = random() * 2 * Math.PI;
    velocity.copy(axis).multiplyScalar(cosine).addScaledVector(tangent, sine * Math.cos(angle))
      .addScaledVector(bitangent, sine * Math.sin(angle)).multiplyScalar(sample(config.speed));
    if (rotation) velocity.applyQuaternion(rotation);
    let size = sample(config.size);
    if (origin) position.add(origin);
    else if (uniforms.worldSpace.value) {
      position.applyMatrix4(matrix);
      velocity.applyMatrix3(linear);
      size *= uniforms.localScale.value;
      if (inverseDelta) {
        inherited.copy(position).sub(spawn.applyMatrix4(previous)).multiplyScalar(inverseDelta);
        if (inherited.lengthSq() <= 30 ** 2) velocity.addScaledVector(inherited, config.velocityInheritance);
      }
    }
    position.toArray(records, offset);
    velocity.toArray(records, offset + 3);
    records[offset + 6] = time;
    records[offset + 7] = lifetime;
    records[offset + 8] = size;
    records[offset + 9] = 2 * Math.PI * random();
    const tone = random();
    records[offset + 10] = lerp(colorLow.r, colorHigh.r, tone);
    records[offset + 11] = lerp(colorLow.g, colorHigh.g, tone);
    records[offset + 12] = lerp(colorLow.b, colorHigh.b, tone);
    records[offset + 13] = sample(config.opacity);
    const death = records[offset + 6] + records[offset + 7];
    if (expiry) recordExpiry(offset / stride, death);
    lastDeath = Math.max(lastDeath, death);
    used = Math.max(used, offset / stride + 1);
    dirtyStart = Math.min(dirtyStart, offset);
    dirtyEnd = Math.max(dirtyEnd, offset + stride);
    wrote = true;
  }

  const burstOrigin = new THREE.Vector3();

  function burst(count, point, frameTime, direction) {
    const issue = burstIssue(config, count);
    if (issue) throw new OperationError('INVALID_PARAMETERS', issue);
    if (paused) throw new OperationError('EMITTER_PAUSED', 'Resume the particle emitter before requesting a burst.');
    // Trigger evaluation precedes tick. Sample this frame's age without
    // advancing the continuous emission schedule or its transform history.
    const time = clock + elapsed(frameTime);
    burstOrigin.fromArray(point);
    if (direction) burstRotation.setFromUnitVectors(axis, burstAxis.fromArray(direction).normalize());
    let spawned = 0;
    while (spawned < count && expiry[1] <= time) {
      birth(time, sample(config.lifetime), null, 0, burstOrigin, direction && burstRotation);
      spawned++;
    }
    skipped = Math.min(Number.MAX_SAFE_INTEGER, skipped + count - spawned);
    lastBurst = { position: [...point], ...(direction && { direction: burstAxis.toArray() }), requested: count, spawned, skipped: count - spawned };
    return lastBurst;
  }

  function elapsed(now) {
    return lastFrame === undefined || now === undefined ? 0 : Math.max(0, (now - lastFrame) / 1000);
  }

  function tick(now, available, continuousPose) {
    const dt = elapsed(now);
    lastFrame = now;
    if (!paused) clock += dt;
    uniforms.clock.value = clock;
    const canBirth = !paused && available && config.enabled && config.emissionRate > 0;
    if (available && (canBirth || clock < lastDeath && !uniforms.worldSpace.value)) {
      anchor.updateWorldMatrix(true, false);
      const matrix = anchor.matrixWorld;
      uniforms.localScale.value = Math.cbrt(Math.abs(matrix.determinant()));
      if (canBirth) {
        linear.setFromMatrix4(matrix);
        if (warming) {
          const mean = (low(config.lifetime) + high(config.lifetime)) / 2;
          const expected = config.emissionRate * mean;
          const count = Math.min(capacity, Math.floor(expected) + Number(random() < expected % 1));
          for (let i = 0; i < count; i++) {
            let lifetime = sample(config.lifetime);
            // Max of independent draws with probability proportional to the range width
            // gives the length-biased distribution of lifetimes among surviving particles.
            if (random() < (high(config.lifetime) - low(config.lifetime)) / (2 * mean)) {
              lifetime = Math.max(lifetime, sample(config.lifetime));
            }
            birth(clock - lifetime * random(), lifetime, matrix, 0);
          }
          warming = false;
        }
        const normalFrame = dt > 0 && dt <= maxBirthGap;
        const inherit = normalFrame && history && continuousPose && config.velocityInheritance ? 1 / dt : 0;
        if (normalFrame && wasEmitting) {
          const demand = carry + dt * config.emissionRate;
          const wholeBirths = Math.floor(demand);
          carry = demand - wholeBirths;
          const count = Math.min(wholeBirths, maxBirthsPerFrame);
          skipped = Math.min(Number.MAX_SAFE_INTEGER, skipped + wholeBirths - count);
          for (let i = 0; i < count; i++) {
            const time = clock - (count - 1 - i + carry) / config.emissionRate;
            birth(time, sample(config.lifetime), matrix, inherit);
          }
        } else carry = 0;
        previous.copy(matrix);
      }
    }
    history = canBirth && continuousPose;
    wasEmitting = canBirth;
    points.visible = clock < lastDeath;
    if (!points.visible) cursor = used = 0;
    if (wrote) {
      wrote = false;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(dirtyStart, dirtyEnd - dirtyStart);
      buffer.needsUpdate = true;
      points.geometry.setDrawRange(0, used);
    }
  }

  return {
    configure, tick, burst,
    control(action) {
      if (action === 'reset') clear(false);
      else {
        paused = action === 'pause';
        history = wasEmitting = false;
        lastFrame = undefined;
      }
    },
    interrupt() { history = false; },
    playback(state, freshSession = false) {
      if (freshSession || revision !== state.revision) clear(freshSession && config.enabled && config.prewarm);
      revision = state.revision;
      if (paused !== state.paused) {
        paused = state.paused;
        history = wasEmitting = false;
        lastFrame = undefined;
      }
    },
    stats() {
      return {
        enabled: config.enabled, paused, simulationSpace: config.simulationSpace, capacity,
        emissionRate: config.emissionRate, submittedSlots: points.visible ? used : 0,
        skippedBirths: skipped, attributeBytes: buffer.array.byteLength,
        ...(lastBurst ? { lastBurst } : {}),
        ...(pointRange ? { pointSizeRange: Array.from(pointRange) } : {}),
      };
    },
    dispose() {
      points.removeFromParent();
      points.geometry.dispose();
      material.dispose();
    },
  };
}
