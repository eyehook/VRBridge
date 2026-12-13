import { GridHelper, Group, Mesh, MeshBasicMaterial, PlaneGeometry, RepeatWrapping } from 'three';

export const floorExtent = 120;
const defaultColor = '#f4f1e8';

export function createGround(scene, textures) {
  const ground = new Group();
  const material = new MeshBasicMaterial({ color: defaultColor });
  const floor = new Mesh(new PlaneGeometry(floorExtent, floorExtent), material);
  floor.rotation.x = -Math.PI / 2;
  const grid = new GridHelper(floorExtent, floorExtent, '#b5b8b8', '#b5b8b8');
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
      grid.visible = appearance === null;
    },
  };
}
