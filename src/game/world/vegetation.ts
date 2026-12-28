import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const CELL_SIZE = 48;

interface Batch {
  origin: THREE.Vector3;
  material: THREE.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  geometries: THREE.BufferGeometry[];
}

export function batchVegetation(vegetation: THREE.Group): THREE.Mesh[] {
  const batches = new Map<string, Batch>();
  const transform = new THREE.Matrix4();
  vegetation.updateMatrixWorld(true);

  for (const plant of vegetation.children) {
    const x = Math.floor(plant.position.x / CELL_SIZE);
    const z = Math.floor(plant.position.z / CELL_SIZE);
    const origin = new THREE.Vector3((x + 0.5) * CELL_SIZE, 0, (z + 0.5) * CELL_SIZE);
    const toCell = new THREE.Matrix4().makeTranslation(-origin.x, 0, -origin.z);

    plant.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      const { material, castShadow, receiveShadow } = part;
      if (Array.isArray(material)) throw new Error('Vegetation parts must use a single material');
      const key = `${x},${z}:${material.id}:${castShadow}:${receiveShadow}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = { origin, material, castShadow, receiveShadow, geometries: [] };
        batches.set(key, batch);
      }
      transform.multiplyMatrices(toCell, part.matrixWorld);
      batch.geometries.push(part.geometry.clone().applyMatrix4(transform));
    });
  }

  return [...batches.values()].map(({ origin, material, castShadow, receiveShadow, geometries }) => {
    const geometry = mergeGeometries(geometries);
    if (!geometry) throw new Error('Could not merge vegetation geometries');
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(origin);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    return mesh;
  });
}
