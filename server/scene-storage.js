import { validateRandomAction } from '../client/random-expression.js';
import { createHeightfield } from '../client/heightfield.js';
import { checkTerrainAsset, readTerrainGrid } from './terrain.js';
import { terrainSelection } from '../client/terrain-schema.js';
import { maxSceneParticleCapacity, particleIssue } from '../client/particle-schema.js';
import { lightNeedsDirection, maxLights } from '../client/lighting-schema.js';
import { isStateAction, stateDefinitions, validateStateAction, validateStateThreshold } from '../client/scene-state.js';
import { uniqueControlInputs, behaviorCollections, matchedTargetIssue } from '../client/behavior-schema.js';
import { hierarchyIssue } from './hierarchy.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { floorSchema, geometryIssue, locomotionSchema, sceneOperations, skySchema, tuple } from '../client/api-schema.js';
import { instanceBytes, maxInstanceCount, packInstances, unpackInstances } from '../client/instance-format.js';
import { invalid } from '../client/operations.js';

import { join } from 'node:path';
import { generateScatter, scatterCount, scatterGenerator } from './scatter.js';
import { instanceDirectory, instanceFilename, sceneDirectory } from './scene-paths.js';

const file = join(sceneDirectory, 'scene.json');
const definitions = sceneOperations({ maxDimension: 1000, maxScale: 1000 });
const recipeSchema = definitions.createScatter.parameters.properties.recipe;
const rowSchema = definitions.getInstances.response.properties.instances.items;
const binaryUrl = name => join(instanceDirectory, name);

function withDefaultLights(objects, nextId) {
  const defaults = [
    { name: 'Hemisphere', light: { kind: 'hemisphere', skyColor: '#e6efff', groundColor: '#8a7765', intensity: 2 } },
    { name: 'Directional', light: { kind: 'directional', color: '#ffffff', intensity: 3,
      direction: [-3, -5, -2].map(value => value / Math.sqrt(38)) } },
  ];
  return [...objects, ...defaults.map((data, index) => ({
    ...data, id: `object-${nextId + index + 1}`, type: 'light', position: [0, 0, 0],
    scale: [1, 1, 1], rotation: [0, 0, 0, 1], visible: true,
  }))];
}

export async function openSceneStorage() {
  let assets = new Map();
  const initial = await load();

  async function load() {
    let bytes;
    try {
      bytes = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        const objects = withDefaultLights([], 0);
        return { nextId: objects.length, objects, collections: new Map() };
      }
      throw error;
    }
    try {
      const { format, nextId, objects, instanceAssets = {}, scatterRecipes = {}, scatterTerrainFrames = {}, animations = [], paths = [], behaviors = {}, floor = null, floorVisible = true, sky = null, terrain = null, locomotion } = JSON.parse(bytes);
      if ((format !== 5 && format !== 6) || !Number.isSafeInteger(nextId) || nextId < 0 ||
          invalid(objects, definitions.list.response) || invalid(floor, floorSchema) || typeof floorVisible !== 'boolean' || invalid(sky, skySchema) || invalid(terrain, terrainSelection) ||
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
      if (lights.length > maxLights || (format === 5 && lights.length) || lights.some(({ light }) => lightNeedsDirection(light))) {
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
        if (invalid(rows, list) || new Set(rows.map(({ id }) => id)).size !== rows.length) {
          throw new Error(`Invalid saved ${kind} definitions or duplicate IDs.`);
        }
      }
      const state = new Map((behaviors.state ?? []).map(row => [row.id, row]));
      for (const { definition } of behaviors.trigger ?? []) {
        validateStateThreshold(definition.source, state);
        const issue = matchedTargetIssue(definition);
        if (issue) throw new Error(issue);
        for (const action of definition.actions) {
          validateRandomAction(action);
          if (isStateAction(action.type)) validateStateAction(action, state);
        }
      }
      const motions = behaviors.motion ?? [];
      if (new Set(motions.map(row => row.definition.target)).size !== motions.length) {
        throw new Error('Only one motion can drive each entity.');
      }
      const controls = behaviors.control ?? [];
      if (controls.some(({ definition }) => !uniqueControlInputs(definition.inputs))) {
        throw new Error('Saved control inputs must be unique by pressable or thumbstick hand and axis.');
      }
      if (controls.filter(({ definition }) => definition.playerPosition).length > 1 ||
          controls.some(({ definition }) => !definition.tracks.length && !definition.playerPosition)) {
        throw new Error('Saved controls must have a binding, and only one may bind the player position.');
      }
      return {
        nextId: format === 5 ? nextId + 2 : nextId, objects: format === 5 ? withDefaultLights(objects, nextId) : objects,
        collections, animations, paths, behaviors, floor, floorVisible, sky, terrain, locomotion,
      };
    } catch (error) {
      throw new Error('Could not load scene-data/scene.json. The saved scene was left intact.', { cause: error });
    }
  }

  async function save({ objects, nextId, collections, animations, paths, behaviors, floor, floorVisible, sky, terrain, locomotion }, signal) {
    const temporary = join(sceneDirectory, `scene-${randomUUID()}.tmp`);
    const nextAssets = new Map();
    const staged = [];
    let committed = false;
    try {
      await mkdir(sceneDirectory, { recursive: true });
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
      await writeFile(temporary, JSON.stringify({ format: 6, objects, nextId, instanceAssets, locomotion, scatterRecipes, ...(Object.keys(scatterTerrainFrames).length ? { scatterTerrainFrames } : {}), ...(floor ? { floor } : {}), ...(floorVisible === false ? { floorVisible } : {}), ...(sky ? { sky } : {}), ...(terrain ? { terrain } : {}), ...(behaviors && Object.values(behaviors).some(rows => rows.length) ? { behaviors } : {}), ...(animations.length ? { animations } : {}), ...(paths.length ? { paths } : {}) }), { flag: 'wx', signal });
      signal?.throwIfAborted();
      await rename(temporary, file);
      committed = true;
      const obsolete = [...assets].filter(([id, asset]) => nextAssets.get(id) !== asset);
      assets = nextAssets;
      await Promise.all(obsolete.map(([, asset]) => rm(binaryUrl(asset.file), { force: true }).catch(() => {})));
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
      if (!committed) await Promise.all(staged.map(url => rm(url, { force: true }).catch(() => {})));
    }
  }

  return { initial, save };
}
