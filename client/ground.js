import { GridHelper, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, RepeatWrapping } from 'three';

export const floorExtent = 120;
const defaultColor = '#f4f1e8';

export function createGround(scene, textures) {
  const ground = new Group();
  const material = new MeshBasicMaterial({ color: defaultColor });
  const lit = new MeshLambertMaterial();
  const floor = new Mesh(new PlaneGeometry(floorExtent, floorExtent), material);
  floor.rotation.x = -Math.PI / 2;
  const makeGrid = size => new GridHelper(size, size, '#b5b8b8', '#b5b8b8');
  let gridSize = floorExtent;
  let grid = makeGrid(gridSize);
  grid.position.y = 0.002;
  ground.add(floor, grid);
  scene.add(ground);

  let visible = true;
  let terrainActive = false;
  const updateVisibility = () => { ground.visible = visible && !terrainActive; };
  let textureAsset;
  let textureId;
  let tileSize;

  function alignTexture() {
    if (!material.map) return;
    // The plane's U points along +X and its V along -Z.
    const { x, z } = ground.position;
    material.map.offset.set((x % tileSize) / tileSize, -(z % tileSize) / tileSize);
  }

  return {
    material,
    setReceiveShadow(enabled) {
      floor.receiveShadow = enabled;
      floor.material = enabled ? lit : material;
    },
    setViewDistance(distance) {
      // Leave room for off-axis rays at the far plane and meter-rounded recentering.
      const size = Math.max(floorExtent, 4 * Math.ceil(distance ?? 50));
      const scale = size / floorExtent;
      if (floor.scale.x === scale) return;
      floor.scale.set(scale, scale, 1);

      // Expand UVs around the original center. Terrain shares the texture sampler.
      const uv = floor.geometry.attributes.uv;
      const position = floor.geometry.attributes.position;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, 0.5 + position.getX(i) * scale / floorExtent, 0.5 + position.getY(i) * scale / floorExtent);
      }
      uv.needsUpdate = true;

      // Bound line count even for kilometer-scale scenes. The surface keeps extending.
      const nextSize = Math.min(size, 1024);
      if (gridSize === nextSize) return;
      gridSize = nextSize;
      const previous = grid;
      grid = makeGrid(gridSize);
      grid.position.copy(previous.position);
      grid.visible = previous.visible;
      ground.remove(previous);
      previous.dispose();
      ground.add(grid);
    },
    setVisible(value) {
      visible = value;
      updateVisibility();
    },
    setTerrainActive(value) {
      terrainActive = value;
      updateVisibility();
    },
    recenter(x, z) {
      const nextX = Math.round(x);
      const nextZ = Math.round(z);
      if (ground.position.x === nextX && ground.position.z === nextZ) return;
      ground.position.set(nextX, 0, nextZ);
      alignTexture();
    },
    async setAppearance(appearance, signal) {
      const nextId = appearance?.textureId;
      if (nextId !== textureId) {
        const nextAsset = nextId ? textures.acquire(nextId) : undefined;
        let map;
        try {
          const source = await nextAsset?.ready;
          signal?.throwIfAborted();
          // A floor sampler must not change the wrapping of an object's texture.
          if (source) {
            map = source.clone();
            map.wrapS = map.wrapT = RepeatWrapping;
          }
        } catch (error) {
          nextAsset?.release();
          throw error;
        }
        material.map?.dispose();
        textureAsset?.release();
        textureAsset = nextAsset;
        textureId = nextId;
        material.map = map ?? null;
        material.needsUpdate = true;
      }
      tileSize = appearance?.tileSize;
      if (material.map) {
        material.map.repeat.setScalar(floorExtent / tileSize);
        alignTexture();
      }
      material.color.set(appearance?.color ?? (appearance ? '#ffffff' : defaultColor));
      lit.color.copy(material.color);
      if (lit.map !== material.map) {
        lit.map = material.map;
        lit.needsUpdate = true;
      }
      grid.visible = appearance === null;
    },
  };
}
