import { animationStorage } from './animation-assets.js';
import { bindMaterial, storedObject } from './materials.js';
import { createHeightfield } from '../client/heightfield.js';
import { checkTerrainAsset, readTerrainGrid } from './terrain.js';
import { terrainSelection } from '../client/terrain-schema.js';
import { maxSceneParticleCapacity, particleIssue } from '../client/particle-schema.js';
import { lightNeedsDirection, maxLights, defaultShadows, shadowSettings } from '../client/lighting-schema.js';
import { stateDefinitions, stateId } from '../client/scene-state.js';
import { behaviorCollections } from '../client/behavior-schema.js';
import { hierarchyIssue } from './hierarchy.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { viewDistanceSchema, fogSchema, floorSchema, geometryIssue, locomotionSchema, sceneOperations, skySchema, tuple } from '../client/api-schema.js';
import { instanceBytes, maxInstanceCount, packInstances, unpackInstances } from '../client/instance-format.js';
import { invalid } from '../client/operations.js';

import { join } from 'node:path';
import { generateScatter, scatterCount, scatterGenerator } from './scatter.js';
import { instanceFilename, sceneDirectory, surfacePayload } from './scene-paths.js';

const definitions = sceneOperations({ maxDimension: 1000, maxScale: 1000 });
const recipeSchema = definitions.createInstances.parameters.properties.recipe;
const rowSchema = definitions.getInstances.response.properties.instances.items;


function defaultLights() {
  const defaults = [
    { name: 'Hemisphere', light: { kind: 'hemisphere', skyColor: '#e6efff', groundColor: '#8a7765', intensity: 2 } },
    { name: 'Directional', light: { kind: 'directional', color: '#ffffff', intensity: 3,
      direction: [-3, -5, -2].map(value => value / Math.sqrt(38)) } },
  ];
  return defaults.map((data, index) => ({
    ...data, id: `object-${index + 1}`, type: 'light', position: [0, 0, 0],
    scale: [1, 1, 1], rotation: [0, 0, 0, 1], visible: true,
  }));
}

export async function openSceneStorage(directory = sceneDirectory, writeManifest = writeFile) {
  const file = join(directory, 'scene.json');
  const instanceDirectory = join(directory, 'instances');
  const binaryUrl = name => join(instanceDirectory, name);
  let assets = new Map();
  const clips = animationStorage(directory);
  const initial = await load();
  const navDirectory = join(directory, 'surfaces');
  const surfaceHashes = rows => new Set((rows ?? []).map(row => row.definition.hash));
  let surfaces = surfaceHashes(initial.behaviors?.navMap);

  async function load() {
    let bytes;
    try {
      bytes = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        const objects = defaultLights();
        return { nextId: objects.length, objects, collections: new Map() };
      }
      throw error;
    }
    try {
      const manifest = JSON.parse(bytes);
      if (manifest.format !== 11) throw new Error('Unsupported scene format. Expected format 11.');
      Object.assign(manifest, await clips.load({
        animations: manifest.animations, assemblies: manifest.assemblies, clipAssets: manifest.clipAssets,
      }));
      const { nextId, objects, materials = [], instanceAssets = {}, scatterRecipes = {}, scatterTerrainFrames = {}, animations = [], clipAssets = [], assemblies = [], spawnLimits, paths = [], behaviors = {}, floor = null, shadows = defaultShadows, floorVisible = true, viewDistance = null, fog = null, sky = null, terrain = null, locomotion } = manifest;
      if (invalid(materials, definitions.listMaterials.response) || new Set(materials.map(m => m.id)).size !== materials.length) {
        throw new Error('Invalid saved materials.');
      }
      const library = new Map(materials.map(m => [m.id, m]));
      for (const o of objects) {
        if (o.materialId !== undefined) {
          if (o.material !== undefined || !o.overrides || typeof o.overrides !== 'object' || Array.isArray(o.overrides)) {
            throw new Error('Invalid shared material binding.');
          }
          bindMaterial(o, {}, library);
        } else if (o.overrides !== undefined) throw new Error('Orphaned material overrides.');
      }
      if (!Number.isSafeInteger(nextId) || nextId < 0 ||
          invalid(objects, { type: 'array', items: definitions.get.response }) || invalid(shadows, shadowSettings) || invalid(floor, floorSchema) || typeof floorVisible !== 'boolean' || invalid(viewDistance, viewDistanceSchema) || invalid(fog, fogSchema) ||
          invalid(sky, skySchema) || invalid(terrain, terrainSelection) ||
          hierarchyIssue(new Map(objects.map(object => [object.id, object]))) ||
          objects.some(({ type, geometry }) => geometry && geometryIssue(type, geometry)) ||
          new Set(objects.map(object => object.id)).size !== objects.length ||
          objects.some(({ id }) => !/^object-[1-9]\d*$/.test(id) || Number(id.slice(7)) > nextId)) {
        throw new Error('Invalid saved scene contents.');
      }
      if (locomotion !== undefined && invalid(locomotion, locomotionSchema)) {
        throw new Error('Invalid saved locomotion settings.');
      }
      const lights = objects.filter(object => object.type === 'light');
      if (lights.length > maxLights || lights.some(({ light }) => lightNeedsDirection(light))) {
        throw new Error('Invalid saved lighting configuration.');
      }
      let particleCapacity = 0;
      for (const { particles } of objects) {
        if (!particles) continue;
        particleCapacity += particles.capacity;
        if (particleCapacity > maxSceneParticleCapacity || particleIssue(particles)) {
          throw new Error('Invalid saved particle configuration.');
        }
      }
      const collections = new Map();
      let total = 0;
      let lastTerrain;
      for (const { id, type, instanceCount, generator } of objects) {
        if (type !== 'instanced') continue;
        total += instanceCount;
        if (total > maxInstanceCount) throw new Error('Invalid saved instance metadata.');
        if (generator === scatterGenerator) {
          const recipe = scatterRecipes[id];
          if (invalid(recipe, recipeSchema) || scatterCount(recipe) !== instanceCount) {
            throw new Error('Invalid saved scatter recipe.');
          }
          let field, terrainFrame;
          if (recipe.terrain) {
            terrainFrame = scatterTerrainFrames[id];
            if (invalid(terrainFrame, tuple(16))) throw new Error('Invalid saved scatter terrain frame.');
            const { terrainId, origin } = recipe.terrain;
            if (lastTerrain?.asset.id !== terrainId) {
              try {
                const asset = await checkTerrainAsset(terrainId);
                lastTerrain = { asset, bytes: await readTerrainGrid(asset) };
              } catch (error) {
                console.warn(`VRBridge startup: terrain ${terrainId} unavailable for scatter ${id}. Scatter placement is unavailable. ${error.message}`);
                collections.set(id, { recipe, terrainFrame, rows: new Map(), unavailable: true });
                continue;
              }
            }
            field = createHeightfield(lastTerrain.asset.manifest, origin, lastTerrain.bytes);
          }
          collections.set(id, generateScatter(recipe, instanceCount, field, terrainFrame));
          continue;
        }
        const asset = instanceAssets[id];
        if (!asset || !Number.isInteger(asset.nextId) ||
            asset.nextId < instanceCount || asset.nextId > 0xffffffff ||
            !instanceFilename.test(asset.file)) {
          throw new Error('Invalid saved instance metadata.');
        }
        const url = binaryUrl(asset.file);
        if ((await stat(url)).size !== instanceCount * instanceBytes) throw new Error('Invalid instance asset size.');
        const rows = new Map();
        let previousId = 0;
        for (const [instanceId, transform] of unpackInstances(await readFile(url))) {
          if (instanceId <= previousId || instanceId > asset.nextId ||
              invalid({ id: instanceId, ...transform }, rowSchema) ||
              Math.abs(Math.hypot(...transform.rotation) - 1) > 0.001) {
            throw new Error('Invalid saved instance transform.');
          }
          rows.set(instanceId, transform);
          previousId = instanceId;
        }
        if (rows.size !== instanceCount) throw new Error('Invalid instance count.');
        const collection = { nextId: asset.nextId, rows };
        collections.set(id, collection);
        assets.set(id, { ...asset, collection });
      }
      for (const [kind, { list }] of Object.entries({ ...behaviorCollections, state: stateDefinitions })) {
        const rows = behaviors[kind] ?? [];
        if (invalid(rows, list) || new Set(rows.map(({ id, owner }) => kind === 'state' ? stateId(id, owner) : id)).size !== rows.length) {
          throw new Error(`Invalid saved ${kind} definitions or duplicate IDs.`);
        }
      }
      // Cross-references are validated after animation restoration in createSceneState.
      return {
        nextId, objects,
        collections, materials, animations, clipAssets, assemblies, spawnLimits, paths, behaviors, floor, shadows, floorVisible, viewDistance, fog, sky, terrain, locomotion,
      };
    } catch (error) {
      throw new Error('Could not load scene-data/scene.json. The saved scene was left intact.', { cause: error });
    }
  }

  async function save({ objects, materials = [], nextId, collections, animations, clipAssets = [], assemblies = [], spawnLimits, paths, behaviors, floor, shadows, floorVisible, viewDistance, fog, sky, terrain, locomotion }, signal) {
    const temporary = join(directory, `scene-${randomUUID()}.tmp`);
    const nextAssets = new Map();
    const staged = [];
    let committed = false;
    try {
      await mkdir(directory, { recursive: true });
      const scatterRecipes = {};
      const scatterTerrainFrames = {};
      for (const [id, collection] of collections) {
        if (collection.recipe) {
          scatterRecipes[id] = collection.recipe;
          if (collection.terrainFrame) scatterTerrainFrames[id] = collection.terrainFrame;
          continue;
        }
        const existing = assets.get(id);
        if (existing?.collection === collection) {
          nextAssets.set(id, existing);
          continue;
        }
        const name = `instances-${randomUUID()}.bin`;
        const url = binaryUrl(name);
        await mkdir(instanceDirectory, { recursive: true });
        staged.push(url);
        await writeFile(url, packInstances(collection.rows), { flag: 'wx', signal });
        nextAssets.set(id, { file: name, nextId: collection.nextId, collection });
      }
      const instanceAssets = Object.fromEntries([...nextAssets].map(([id, { file, nextId }]) => [id, { file, nextId }]));
      const nextSurfaces = surfaceHashes(behaviors?.navMap);
      for (const row of behaviors?.navMap ?? []) {
        const bytes = row[surfacePayload];
        if (!bytes) continue;
        const { hash } = row.definition;
        const destination = join(navDirectory, hash);
        const temp = join(navDirectory, randomUUID() + '.tmp');
        await mkdir(navDirectory, { recursive: true });
        try {
          await writeFile(temp, bytes, { flag: 'wx', signal });
          await rename(temp, destination);
        } finally {
          await rm(temp, { force: true }).catch(() => {});
        }
        if (!surfaces.has(hash)) staged.push(destination);
      }
      const animationFiles = await clips.stage({ animations, assemblies, clipAssets }, staged, signal);
      ({ animations, assemblies, clipAssets } = animationFiles.body);
      await writeManifest(temporary, JSON.stringify({ format: 11, shadows, objects: objects.map(storedObject), materials, nextId, instanceAssets, locomotion, scatterRecipes, ...(Object.keys(scatterTerrainFrames).length ? { scatterTerrainFrames } : {}), ...(floor ? { floor } : {}), ...(floorVisible === false ? { floorVisible } : {}), ...(viewDistance != null ? { viewDistance } : {}), ...(fog ? { fog } : {}), ...(sky ? { sky } : {}), ...(terrain ? { terrain } : {}), ...(behaviors && Object.values(behaviors).some(rows => rows.length) ? { behaviors } : {}), ...(animations.length ? { animations } : {}), spawnLimits, ...(assemblies.length ? { assemblies } : {}), ...(clipAssets.length ? { clipAssets } : {}), ...(paths.length ? { paths } : {}) }), { flag: 'wx', signal });
      signal?.throwIfAborted();
      await rename(temporary, file);
      committed = true;
      await animationFiles.committed();
      for (const hash of surfaces) {
        if (!nextSurfaces.has(hash)) await rm(join(navDirectory, hash), { force: true }).catch(() => {});
      }
      surfaces = nextSurfaces;
      const obsolete = [...assets].filter(([id, asset]) => nextAssets.get(id) !== asset);
      assets = nextAssets;
      await Promise.all(obsolete.map(([, asset]) => rm(binaryUrl(asset.file), { force: true }).catch(() => {})));
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
      if (!committed) await Promise.all(staged.map(url => rm(url, { force: true }).catch(() => {})));
    }
  }

  return { initial, save, navDirectory };
}
