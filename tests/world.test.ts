import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { heightAt } from '../src/game/world/terrain';
import { resolveCollisions } from '../src/game/player/collision';
import { terrainRay } from '../src/game/combat/terrainRay';
import { batchVegetation } from '../src/game/world/vegetation';
import { props } from '../src/game/world/props';

describe('terrain', () => {
  it('is flat at the nest and rises at the rim', () => {
    expect(heightAt(0, 0)).toBeCloseTo(0);
    expect(heightAt(3, 4)).toBeCloseTo(0);
    expect(heightAt(110, 0)).toBeGreaterThan(15);
  });

  it('is deterministic', () => {
    expect(heightAt(12.3, -40.1)).toBe(heightAt(12.3, -40.1));
  });
});

describe('resolveCollisions', () => {
  it('pushes the player out of a collider', () => {
    const pos = { x: 0.5, z: 0 };
    resolveCollisions(pos, 0.5, [{ x: 0, z: 0, r: 1 }], 100);
    expect(Math.hypot(pos.x, pos.z)).toBeCloseTo(1.5);
  });

  it('handles exact overlap without NaN', () => {
    const pos = { x: 2, z: 2 };
    resolveCollisions(pos, 0.5, [{ x: 2, z: 2, r: 1 }], 100);
    expect(Number.isFinite(pos.x)).toBe(true);
    expect(pos.x).toBeCloseTo(3.5);
  });

  it('keeps the player inside the arena', () => {
    const pos = { x: 300, z: 0 };
    resolveCollisions(pos, 0.5, [], 95);
    expect(pos.x).toBeCloseTo(95);
  });
});

describe('terrainRay', () => {
  const flat = (): number => 0;
  it('hits the ground when aimed down', () => {
    const d = terrainRay({ x: 0, y: 2, z: 0 }, { x: 0, y: -1, z: 0 }, 10, flat, 0.1);
    expect(d).not.toBeNull();
    expect(d as number).toBeGreaterThan(2);
    expect(d as number).toBeLessThan(2.2);
  });

  it('returns null for a level ray above ground', () => {
    expect(terrainRay({ x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: -1 }, 50, flat)).toBeNull();
  });
});

describe('batchVegetation', () => {
  it('opts in only the four static vegetation props', () => {
    expect(props.ids().filter((id) => props.get(id).batchVegetation)).toEqual([
      'pohutukawa', 'ponga', 'cabbageTree', 'flax',
    ]);
  });

  it('merges matching parts per cell and preserves nested transforms and culling bounds', () => {
    const vegetation = new THREE.Group();
    const plant = new THREE.Group();
    plant.position.set(10, 2, 5);
    plant.rotation.y = Math.PI / 2;
    const geometry = new THREE.PlaneGeometry();
    const material = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    const leaf = new THREE.Mesh(geometry, material);
    leaf.position.set(1, 3, 0);
    leaf.rotation.x = Math.PI / 4;
    leaf.castShadow = leaf.receiveShadow = true;
    const second = leaf.clone();
    second.position.x += 2;
    plant.add(leaf, second);
    const distant = plant.clone();
    distant.position.x = -65;
    vegetation.add(plant, distant);

    const batches = batchVegetation(vegetation);

    expect(batches).toHaveLength(2);
    const [near, far] = batches;
    expect(near.material).toBe(material);
    expect(near.castShadow).toBe(true);
    expect(near.receiveShadow).toBe(true);
    expect(near.frustumCulled).toBe(true);
    expect(near.geometry.index?.count).toBe(2 * geometry.index!.count);
    const original = geometry.getAttribute('position');
    const merged = near.geometry.getAttribute('position');
    for (const [partIndex, part] of [leaf, second].entries()) {
      for (let i = 0; i < original.count; i++) {
        const expected = new THREE.Vector3().fromBufferAttribute(original, i).applyMatrix4(part.matrixWorld);
        const actual = new THREE.Vector3().fromBufferAttribute(merged, partIndex * original.count + i);
        expect(near.geometry.boundingSphere?.containsPoint(actual)).toBe(true);
        expect(actual.add(near.position).distanceTo(expected)).toBeCloseTo(0, 5);
      }
    }
    expect(near.position.distanceTo(far.position)).toBeGreaterThan(0);
  });

  it('does not mix materials or different shadow flags', () => {
    const vegetation = new THREE.Group();
    const plant = new THREE.Group();
    const base = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial());
    const caster = base.clone();
    caster.castShadow = true;
    const receiver = base.clone();
    receiver.receiveShadow = true;
    const otherMaterial = base.clone();
    otherMaterial.material = base.material.clone();
    plant.add(base, caster, receiver, otherMaterial);
    vegetation.add(plant);

    const batches = batchVegetation(vegetation);
    expect(batches).toHaveLength(4);
    expect(batches.map(({ material, castShadow, receiveShadow }) => [
      material === base.material, castShadow, receiveShadow,
    ])).toEqual([
      [true, false, false],
      [true, true, false],
      [true, false, true],
      [false, false, false],
    ]);
    expect(batches[3].material).toBe(otherMaterial.material);
  });

  it('returns no mesh for empty vegetation', () => {
    expect(batchVegetation(new THREE.Group())).toEqual([]);
  });

  it('rejects multi-material parts rather than silently replacing their materials', () => {
    const vegetation = new THREE.Group();
    const material = new THREE.MeshStandardMaterial();
    vegetation.add(new THREE.Mesh(new THREE.BoxGeometry(), [material, material]));
    expect(() => batchVegetation(vegetation)).toThrow('Vegetation parts must use a single material');
  });
});
