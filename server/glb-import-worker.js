import { modelRig } from '../client/model-control-schema.js';
import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import {
  DoubleSide, InterpolateDiscrete, InterpolateLinear, LoadingManager, Matrix4, PropertyBinding,
  Quaternion, Texture, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { encodeMesh, meshLimits } from '../client/mesh-format.js';
import { maxClipTimes } from './animation.js';
import { meshDescriptor } from './meshes.js';
import { imageInfo } from './textures.js';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function header(bytes) {
  check(bytes.length >= 28 && bytes.toString('ascii', 0, 4) === 'glTF' &&
    bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length, 'Expected a complete glTF 2.0 GLB.');
  const size = bytes.readUInt32LE(12);
  check(bytes.readUInt32LE(16) === 0x4e4f534a && size <= bytes.length - 20, 'Invalid GLB JSON chunk.');
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + size));
  check(json.asset?.version === '2.0' && !json.extensionsRequired?.length, 'Use glTF 2.0 core features without required extensions.');
  check(json.buffers?.length === 1 && json.buffers[0].uri === undefined &&
    (json.images ?? []).every(image => image.uri === undefined && Number.isInteger(image.bufferView)),
  'Embed all buffers and images in the GLB.');
  if (!workerData.native) check(!json.skins?.length && (json.meshes ?? []).every(mesh => mesh.primitives.every(primitive =>
    !primitive.targets?.length && (primitive.mode ?? 4) === 4 && primitive.attributes.POSITION !== undefined)),
  'Only rigid triangle meshes are supported.');
  if (!workerData.native) check((json.materials ?? []).every(material => (material.alphaMode ?? 'OPAQUE') !== 'MASK'),
    'Alpha-cutout materials are unsupported.');
  check((json.meshes ?? []).reduce((sum, mesh) => sum + mesh.primitives.length, 0) <= 128,
    'GLB import supports up to 128 mesh primitives.');
  check((json.nodes?.length ?? 0) <= 128 && (json.animations?.length ?? 0) <= 32,
    'GLB import supports up to 128 source nodes and 32 animations.');
  check((json.accessors ?? []).every(accessor => Number.isSafeInteger(accessor.count) &&
    accessor.count >= 0 && accessor.count <= meshLimits.maxTriangles * 3), 'Invalid or oversized GLB accessor.');

  const parents = new Map();
  for (const [parent, node] of (json.nodes ?? []).entries()) {
    if (node.matrix) {
      const matrix = new Matrix4().fromArray(node.matrix);
      const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
      matrix.decompose(position, rotation, scale);
      const rebuilt = new Matrix4().compose(position, rotation, scale);
      check(matrix.elements.every((value, index) => Math.abs(value - rebuilt.elements[index]) <= 1e-6 * Math.max(1, Math.abs(value))),
        'GLB node matrices must decompose without shear.');
    }
    for (const child of node.children ?? []) {
      check(json.nodes[child] && !parents.has(child), 'GLB nodes must form a tree.');
      parents.set(child, parent);
    }
  }
  for (const child of parents.keys()) {
    const seen = new Set([child]);
    for (let parent = parents.get(child); parent !== undefined; parent = parents.get(parent)) {
      check(!seen.has(parent), 'GLB node hierarchy contains a cycle.');
      seen.add(parent);
    }
  }
  const scene = json.scenes?.[json.scene ?? 0];
  check(scene?.nodes?.length && new Set(scene.nodes).size === scene.nodes.length &&
    scene.nodes.every(node => json.nodes[node] && !parents.has(node)), 'The default GLB scene has invalid roots.');
  return json;
}

function components(attribute, width, flipV = false) {
  if (!attribute) return undefined;
  check(attribute.itemSize >= width, 'Invalid GLB vertex attribute.');
  const values = [];
  for (let i = 0; i < attribute.count; i++) {
    for (let axis = 0; axis < width; axis++) {
      const value = attribute.getComponent(i, axis);
      values.push(axis === 1 && flipV ? 1 - value : value);
    }
  }
  return values;
}

const nameOf = (value, fallback) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) || fallback;
const uniform = scale => Math.abs(scale.x - scale.y) <= 1e-6 && Math.abs(scale.x - scale.z) <= 1e-6;

async function convert(bytes) {
  const json = header(bytes);
  if (workerData.native) {
    check((json.images?.length ?? 0) <= 32 && (json.textures?.length ?? 0) <= 64, 'Limit model textures to 32 images and 64 samplers.');
    check(json.scenes.length === 1 && !json.cameras?.length, 'Use one scene without cameras.');
    check((json.extensionsUsed ?? []).every(id => ['KHR_materials_unlit','KHR_texture_transform'].includes(id)),
      'Export using core glTF, unlit materials or texture transforms only.');
    check((json.meshes ?? []).every(mesh => mesh.primitives.every(p => (p.mode ?? 4) === 4 &&
      p.attributes.POSITION !== undefined && p.attributes.JOINTS_1 === undefined && p.attributes.WEIGHTS_1 === undefined &&
      (p.targets?.length ?? 0) <= 64)), 'Use triangles, up to four skin influences and 64 morph targets per mesh.');
    check((json.accessors ?? []).reduce((n,a) => n+a.count,0) <= 4000000, 'Too many model accessor elements.');
    check((json.skins ?? []).every(s => s.joints.length && s.joints.length <= 128 &&
      new Set(s.joints).size === s.joints.length && s.joints.every(i => json.nodes[i]) &&
      (s.inverseBindMatrices === undefined || json.accessors[s.inverseBindMatrices]?.count === s.joints.length)),
      'Invalid skeleton joints or inverse bind matrices.');
  }
  const warnings = new Set();
  if (json.extensionsUsed?.length) warnings.add('Optional glTF extensions are interpreted using their core fallbacks.');
  if (json.scenes.length > 1) warnings.add('Only the default GLB scene was imported.');
  const textures = new Map();
  const meshes = new Map();
  const geometries = new WeakMap();
  const manager = new LoadingManager();
  manager.setURLModifier(() => { throw new Error('External GLB resources are unsupported.'); });
  let imagePixels = 0;
  const loader = new GLTFLoader(manager).register(parser => ({
    name: 'VRBridgeEmbeddedImages',
    async loadTexture(index) {
      const source = parser.json.images[parser.json.textures[index].source];
      check(source, 'Invalid embedded GLB texture.');
      if (parser.json.textures[index].sampler !== undefined) {
        const sampler = parser.json.samplers?.[parser.json.textures[index].sampler];
        if (sampler && Object.values(sampler).some(value => typeof value === 'number')) {
          warnings.add('Texture sampling settings use VRBridge defaults.');
        }
      }
      const image = Buffer.from(await parser.getDependency('bufferView', source.bufferView));
      const info = imageInfo(image);
      check(info && image.length <= 8 * 1024 * 1024 &&
        Math.min(info.width, info.height) >= 1 && Math.max(info.width, info.height) <= 2048,
      'Embedded textures must be PNG or JPEG, at most 8 MiB and 2048 pixels per side.');
      imagePixels += info.width * info.height;
      check(!workerData.native || imagePixels <= 16777216, 'Limit decoded model images to 16 megapixels.');
      const name = 'GLB image ' + createHash('sha256').update(image).digest('hex');
      const id = createHash('sha256').update(name.toLowerCase()).digest('hex');
      textures.set(id, { bytes: image, metadata: { id, name, ...info } });
      const texture = new Texture();
      texture.userData.nativeId = id;
      return texture;
    },
  }));
  const { scene, animations } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  if (workerData.native) {
    let bones = 0, meshes = 0, morphTargets = 0, triangles = 0;
    scene.traverse(node => {
      if (node.isBone) bones++;
      if (!node.isMesh) return;
      meshes++;
      const geometry = node.geometry;
      const count = geometry.attributes.position.count;
      triangles += (geometry.index?.count ?? count) / 3;
      morphTargets += node.morphTargetInfluences?.length ?? 0;
      const attributes = [...Object.values(geometry.attributes), ...Object.values(geometry.morphAttributes).flat()];
      check(attributes.every(a => a.count === count && (a.isInterleavedBufferAttribute ? a.data.array : a.array).every(Number.isFinite)),
        'Mesh and morph attributes must match the vertex count and contain finite values.');
      if (geometry.index) check(geometry.index.array.every(i => i < count), 'Invalid mesh index.');
      if (!node.isSkinnedMesh) return;
      const {skinIndex, skinWeight} = geometry.attributes;
      check(skinIndex?.itemSize === 4 && skinWeight?.itemSize === 4 &&
        skinIndex.count === count && skinWeight.count === count, 'Expected four weights and joints per vertex.');
      check(node.skeleton.boneInverses.every(m => m.elements.every(Number.isFinite) && m.determinant() !== 0) &&
        node.skeleton.bones.every(bone => scene.getObjectById(bone.id)), 'Invalid bind matrices or detached joints.');
      for (let i = 0; i < count; i++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          const joint = skinIndex.getComponent(i,k), weight = skinWeight.getComponent(i,k);
          check(Number.isInteger(joint) && joint >= 0 && joint < node.skeleton.bones.length &&
            Number.isFinite(weight) && weight >= 0, 'Invalid skin index or weight.');
          sum += weight;
        }
        check(Math.abs(sum - 1) < .02, 'Skin weights must sum to one.');
      }
    });
    check(meshes && triangles <= meshLimits.maxTriangles, 'Model needs triangle geometry within the mesh budget.');
    const names = new Set();
    const clips = animations.map((clip,index) => {
      const name = nameOf(clip.name, 'Animation ' + (index+1));
      check(!names.has(name) && clip.duration > 0 && clip.duration <= 86400, 'Use unique clip names and positive durations up to one day.');
      names.add(name);
      const nodes = new Set();
      const channels = new Set();
      for (const track of clip.tracks) {
        const {nodeName, propertyName} = PropertyBinding.parseTrackName(track.name);
        const node = scene.getObjectByName(nodeName);
        check(node && nodeName.length <= 120 && !channels.has(track.name) && ['position','quaternion','scale','morphTargetInfluences'].includes(propertyName),
          'Use named animated nodes with distinct transform or morph channels.');
        channels.add(track.name);
        nodes.add(nodeName);
        const size = propertyName === 'morphTargetInfluences' ? node.morphTargetInfluences?.length :
          propertyName === 'quaternion' ? 4 : 3;
        check(track.getValueSize() === size * (track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline ? 3 : 1) &&
          track.times.every((t,i) => Number.isFinite(t) && t >= 0 && (!i || track.times[i-1] < t)) &&
          track.values.every(Number.isFinite), 'Invalid animation samples.');
      }
      return {name, duration: clip.duration, nodes: [...nodes]};
    });
    const { jointNames, morphMeshes } = modelRig(scene);
    return {meshes, bones, morphTargets, clips, jointNames, morphMeshes};
  }
  const nodes = [];
  const mapped = new Map();
  const usedImages = new Set();

  function geometryId(geometry, flip) {
    let variants = geometries.get(geometry);
    if (!variants) geometries.set(geometry, variants = new Map());
    if (variants.has(flip)) return variants.get(flip);
    const { position, normal, uv, color } = geometry.attributes;
    check(position?.count <= meshLimits.maxVertices && (geometry.index?.count ?? position.count) <= meshLimits.maxTriangles * 3,
      'A GLB primitive exceeds the native mesh limits.');
    const bytes = encodeMesh({
      positions: components(position, 3), normals: components(normal, 3), uvs: components(uv, 2, flip),
      colors: components(color, 3),
      indices: geometry.index ? Array.from(geometry.index.array) : Array.from({ length: position.count }, (_, i) => i),
    });
    const metadata = meshDescriptor(bytes);
    meshes.set(metadata.meshId, { bytes, metadata });
    variants.set(flip, metadata.meshId);
    return metadata.meshId;
  }

  function geometry(node) {
    const { material } = node;
    check(!Array.isArray(material), 'Unexpected multi-material GLB primitive.');
    const textureId = material.map?.userData.nativeId;
    const emissiveUsesTexture = Boolean(textureId && material.emissiveMap?.userData.nativeId === textureId &&
      material.map.channel === material.emissiveMap.channel);
    if (material.normalMap || material.roughnessMap || material.metalnessMap || material.aoMap ||
        (material.emissiveMap && !emissiveUsesTexture)) {
      warnings.add('Only base-color textures are represented in VRBridge materials.');
    }
    check(material.emissiveIntensity === undefined || (Number.isFinite(material.emissiveIntensity) &&
      material.emissiveIntensity >= 0 && material.emissiveIntensity <= 1000), 'Emissive intensity must be between 0 and 1000.');
    if (node.geometry.attributes.color?.itemSize > 3) warnings.add('Vertex color alpha was omitted.');
    check(!material.map || textureId, 'Unsupported base-color texture.');
    check(!textureId || (node.geometry.hasAttribute('uv') && material.map.channel === 0),
      'Base-color textures require TEXCOORD_0.');
    if (textureId && material.transparent && material.opacity === 1) {
      warnings.add('Texture-only alpha blending is unavailable at full material opacity.');
    }
    if (textureId) usedImages.add(textureId);
    return {
      meshId: geometryId(node.geometry, Boolean(textureId)),
      material: {
        color: '#' + material.color.getHexString(), opacity: material.transparent ? material.opacity : 1,
        roughness: material.roughness ?? 1, metalness: material.metalness ?? 0,
        ...(material.emissive?.getHex() ? { emissive: '#' + material.emissive.getHexString() } : {}),
        ...(material.emissiveIntensity !== undefined && material.emissiveIntensity !== 1 ? { emissiveIntensity: material.emissiveIntensity } : {}),
        ...(emissiveUsesTexture ? { emissiveUsesTexture } : {}),
        doubleSided: material.side === DoubleSide, ...(textureId ? { textureId } : {}),
      },
    };
  }

  function visit(node, parent) {
    if (node.isCamera || node.isLight) warnings.add('GLB cameras and lights were imported as transform groups.');
    check(nodes.length < 127, 'The GLB hierarchy exceeds the native import node limit.');
    const key = 'node' + nodes.length;
    const group = !node.isMesh || node.children.length > 0;
    check(node.scale.toArray().every(value => Number.isFinite(value) && value > 0) && (!group || uniform(node.scale)),
      'Use positive scales and uniform scale on GLB groups.');
    const transform = {
      position: node.position.toArray(), rotation: node.quaternion.clone().normalize().toArray(),
      scale: group ? node.scale.x : node.scale.toArray(),
    };
    const name = nameOf(node.name, node.isMesh ? 'Mesh' : 'Group');
    nodes.push({ key, parent, name, group, ...transform, ...(!group ? geometry(node) : {}) });
    mapped.set(node, { key, group });
    if (group && node.isMesh) {
      check(nodes.length < 127, 'The GLB hierarchy exceeds the native import node limit.');
      nodes.push({ key: 'node' + nodes.length, parent: key, name: name + ' geometry', group: false, ...geometry(node) });
    }
    for (const child of node.children) visit(child, key);
  }

  for (const node of scene.children) visit(node, 'root');
  check(meshes.size, 'The default GLB scene contains no supported mesh geometry.');
  let slots = 0;
  const clips = animations.map((animation, index) => {
    const times = [...new Set([0, ...animation.tracks.flatMap(track => Array.from(track.times))])].sort((a, b) => a - b);
    if (times.length === 1) times.push(times[0] + 1 / 30);
    slots += times.length * animation.tracks.length;
    check(times.length <= maxClipTimes && slots <= 250_000 && times[0] >= 0 && times.at(-1) <= 86400,
      'GLB animation exceeds the native keyframe or channel sample limit.');
    const channels = animation.tracks.map(track => {
      const binding = PropertyBinding.parseTrackName(track.name);
      const target = PropertyBinding.findNode(scene, binding.nodeName);
      const native = mapped.get(target);
      const property = binding.propertyName === 'quaternion' ? 'rotation' : binding.propertyName;
      check(native && ['position', 'rotation', 'scale'].includes(property), 'Only node transform animation is supported.');
      const interpolation = track.getInterpolation();
      check(interpolation === InterpolateLinear || interpolation === InterpolateDiscrete,
        'Use linear or step GLB animation interpolation.');
      const sample = track.createInterpolant();
      const inverse = target.quaternion.clone().normalize().invert();
      const values = times.map(time => {
        const value = sample.evaluate(time);
        if (property === 'rotation') return new Quaternion().fromArray(value).normalize().premultiply(inverse).normalize().toArray();
        const vector = new Vector3().fromArray(value);
        if (property === 'position') return vector.sub(target.position).toArray();
        vector.divide(target.scale);
        check(!native.group || uniform(vector), 'GLB animates a group with nonuniform scale.');
        return native.group ? vector.x : vector.toArray();
      });
      return { targetId: native.key, property, values, easing: interpolation === InterpolateDiscrete ? 'step' : 'linear' };
    });
    check(channels.length, 'GLB animation has no transform channels.');
    return { name: nameOf(animation.name, 'Animation ' + (index + 1)), times, channels };
  });
  return { nodes, clips, meshes: [...meshes.values()], textures: [...usedImages].map(id => textures.get(id)), warnings: [...warnings] };
}

try {
  parentPort.postMessage(await convert(Buffer.from(workerData.bytes)));
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
