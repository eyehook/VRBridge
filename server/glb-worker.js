import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import {
  BufferAttribute, BufferGeometry, DoubleSide, FrontSide, Group, Matrix4, Mesh,
  MeshStandardMaterial, Scene, SRGBColorSpace, Texture,
} from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { primitive } from '../client/primitive.js';
import { createTransformEvaluator } from '../client/animation.js';
import { decodeMesh } from '../client/mesh-format.js';
import { entityMatrix, groupParentId, parentMatrix } from './hierarchy.js';
import { meshDirectory, textureDirectory } from './scene-paths.js';
import { imageInfo } from './textures.js';
import { bakeGlbAnimations } from './glb-animation.js';
import { OperationError } from '../client/operations.js';

// This worker owns the compatibility shim. The server and browser globals are untouched.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const twoSided = new Set(['plane', 'circle', 'ring', 'teapot']);
const label = entity => entity.label ?? entity.name ?? entity.id;
const noTracks = [];

function setMatrix(node, matrix) {
  node.matrixAutoUpdate = false;
  node.matrix.copy(matrix);
}

async function uploadedGeometry(id) {
  const data = decodeMesh(await readFile(join(meshDirectory, id, 'mesh.bin')));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  if (data.normals) geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
  else geometry.computeVertexNormals();
  if (data.uvs) geometry.setAttribute('uv', new BufferAttribute(data.uvs, 2));
  if (data.colors) geometry.setAttribute('color', new BufferAttribute(data.colors, 3));
  return geometry;
}

async function uploadedTexture(id) {
  const bytes = await readFile(join(textureDirectory, id, 'image'));
  const info = imageInfo(bytes);
  if (!info || Math.min(info.width, info.height) < 1 || Math.max(info.width, info.height) > 2048) {
    throw new Error('Expected a supported PNG or JPEG texture.');
  }
  const texture = new Texture({ ...info, bytes });
  texture.colorSpace = SRGBColorSpace;
  texture.flipY = false;
  texture.userData.mimeType = info.mimeType;
  return texture;
}

function binaryExporter() {
  return new GLTFExporter().register(writer => {
    const images = new Map();
    // Three r180 normally encodes images with canvas. These PNG/JPEG bytes already
    // have the required encoding. Embed them through the writer's binary buffer path.
    writer.processImage = image => {
      if (images.has(image)) return images.get(image);
      const definition = { mimeType: image.mimeType };
      const index = (writer.json.images ??= []).push(definition) - 1;
      images.set(image, index);
      writer.pending.push(writer.processBufferViewImage(new Blob([image.bytes])).then(view => {
        definition.bufferView = view;
      }));
      return index;
    };
    return {};
  });
}

async function build({ objects, selected, collections, terrain, floor, animationMode, tracks }) {
  const warnings = [];
  const warn = (entity, message) => warnings.push(`${label(entity)} (${entity.id}): ${message}`);
  if (terrain) warnings.push('The active heightfield terrain is omitted.');
  else if (floor) warnings.push('The authored floor surface is omitted.');
  const scene = new Scene();
  scene.name = 'VRBridge';
  const geometries = new Set();
  const materials = new Set();
  const textures = new Map();
  const meshes = new Map();
  const texturedGeometries = new Map();
  const nodes = new Map();
  const frames = new Map();
  const evaluator = createTransformEvaluator();
  let meshCount = 0;
  let groupCount = 0;

  function authoredFrame(entity) {
    if (frames.has(entity.id)) return frames.get(entity.id);
    const parent = entity.parent;
    const ancestor = parent?.kind === 'group' ? authoredFrame(objects.get(parent.id)) : null;
    const reference = parent?.kind === 'reference' ? parent.reference : ancestor?.reference;
    let matrix;
    if (!reference) {
      const frame = parentMatrix(parent, () => ancestor.matrix, id => objects.get(id).pivot);
      matrix = frame.multiply(entityMatrix(entity, evaluator, noTracks, 0, frame));
    }
    const result = { matrix, reference, hidden: entity.visible === false || ancestor?.hidden };
    frames.set(entity.id, result);
    return result;
  }

  async function meshParts(entity) {
    let geometry;
    try {
      if (entity.meshId) {
        if (!meshes.has(entity.meshId)) meshes.set(entity.meshId, uploadedGeometry(entity.meshId));
        geometry = await meshes.get(entity.meshId);
      } else if (Object.hasOwn(primitive, entity.type)) {
        geometry = primitive[entity.type](entity.geometry);
      } else {
        warn(entity, `Unsupported geometry type "${entity.type}".`);
        return null;
      }
      geometries.add(geometry);
    } catch (error) {
      warn(entity, `Geometry could not be read (${error.code ?? error.message}).`);
      return null;
    }

    const { color, opacity, roughness, metalness, emissive = '#000000', emissiveIntensity = 1,
      doubleSided, textureId, emissiveUsesTexture } = entity.material;
    const material = new MeshStandardMaterial({
      color, opacity, roughness, metalness, emissive, emissiveIntensity, transparent: opacity < 1,
      side: (doubleSided ?? twoSided.has(entity.type)) ? DoubleSide : FrontSide,
      vertexColors: geometry.hasAttribute('color'),
    });
    materials.add(material);
    if (textureId && !geometry.hasAttribute('uv')) {
      warn(entity, `Texture ${textureId} omitted because the mesh has no UV coordinates.`);
    } else if (textureId) {
      try {
        if (!textures.has(textureId)) textures.set(textureId, uploadedTexture(textureId));
        material.map = await textures.get(textureId);
        if (emissiveUsesTexture) material.emissiveMap = material.map;
      } catch (error) {
        warn(entity, `Texture ${textureId} omitted (${error.code ?? error.message}).`);
      }
    }
    // glTF uses a top-left UV origin, while the viewer flips the source image.
    if (material.map) {
      if (!texturedGeometries.has(geometry)) {
        const flipped = geometry.clone();
        geometries.add(flipped);
        const uv = flipped.getAttribute('uv');
        for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
        texturedGeometries.set(geometry, flipped);
      }
      geometry = texturedGeometries.get(geometry);
    }
    return { geometry, material };
  }

  try {
    for (const id of selected) {
      const entity = objects.get(id);
      if (entity.light || entity.type === 'particleEmitter') continue;
      const { reference, hidden } = authoredFrame(entity);
      if (reference) {
        warn(entity, `Omitted because ${reference} parenting requires a viewer pose.`);
        continue;
      }
      let node;
      if (entity.type === 'group') {
        node = new Group();
        groupCount++;
      } else {
        const collection = collections.get(id);
        if (collection?.unavailable) {
          warn(entity, 'Scatter placements are unavailable because their terrain asset could not be loaded.');
          continue;
        }
        if (entity.type === 'instanced' && !collection?.rows.size) continue;
        const parts = await meshParts(entity);
        if (!parts) continue;
        const { geometry, material } = parts;
        if (entity.type === 'instanced') {
          node = new Group();
          groupCount++;
          for (const [instanceId, row] of collection.rows) {
            const mesh = new Mesh(geometry, material);
            mesh.name = `${label(entity)} [${instanceId}]`;
            mesh.position.fromArray(row.position);
            mesh.quaternion.fromArray(row.rotation);
            mesh.scale.fromArray(row.scale);
            node.add(mesh);
            meshCount++;
          }
        } else {
          node = new Mesh(geometry, material);
          meshCount++;
        }
      }
      if (hidden) warn(entity, 'Saved visibility is hidden. The GLB includes this node as visible.');
      node.name = label(entity);
      nodes.set(id, node);
    }
    if (!meshCount) return { warnings };
    for (const [id, node] of nodes) {
      const entity = objects.get(id);
      const parentId = groupParentId(entity);
      const parent = nodes.get(parentId);
      const matrix = authoredFrame(entity).matrix;
      const local = parent ? new Matrix4().copy(frames.get(parentId).matrix).invert().multiply(matrix) : matrix;
      setMatrix(node, local);
      (parent ?? scene).add(node);
    }
    const animations = animationMode === 'none' ? [] : bakeGlbAnimations(objects, nodes, tracks, animationMode, warn);
    if (animations.length) {
      for (const node of nodes.values()) node.matrix.decompose(node.position, node.quaternion, node.scale);
    }
    const bytes = await binaryExporter().parseAsync(scene, { binary: true, animations });
    return { bytes, meshCount, groupCount, warnings,
      ...(animationMode === 'none' ? {} : { animationCount: animations.length }) };
  } finally {
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of await Promise.allSettled(textures.values())) {
      if (texture.status === 'fulfilled') texture.value.dispose();
    }
    scene.clear();
  }
}

try {
  const result = await build(workerData);
  parentPort.postMessage(result, result.bytes ? [result.bytes] : []);
} catch (error) {
  if (!(error instanceof OperationError)) throw error;
  parentPort.postMessage({ error: { code: error.code, message: error.message } });
}
