/**
 * Components that let a scene file describe what is drawn, and the view that draws them.
 */

import {
  defineTable,
  getWorldMatrix,
  t,
  type EntityId,
  type InferRow,
  type TableDef,
  type WorldStore,
} from '@periberri/core';
import {
  boxGeometry3D,
  cylinderGeometry3D,
  planeGeometry3D,
  sphereGeometry3D,
  type Geometry3D,
} from './geometry3d.ts';
import {
  Material3D,
  MeshNode3D,
  Node3D,
  PerspectiveCamera3D,
  PointLightNode3D,
  Scene3D,
  hexToRgb3D,
  type Color3Tuple,
} from './scene3d.ts';

/** Sky, fog and the light that reaches everywhere. A scene uses the first one it has. Colors are `#rrggbb`. */
export const Environment3D = defineTable('Environment3D', {
  background: t.str('#d3e3f1'),
  fogColor: t.str('#d3e3f1'),
  fogNear: t.f32(0),
  /** Distance at which fog hides everything. `0` turns fog off. */
  fogFar: t.f32(0),
  sunColor: t.str('#fff5e6'),
  sunIntensity: t.f32(0.85),
  /** Direction towards the sun. */
  sunX: t.f32(-0.458),
  sunY: t.f32(0.825),
  sunZ: t.f32(0.33),
  skyLight: t.str('#dbe8f7'),
  groundLight: t.str('#adb5bf'),
  ambientIntensity: t.f32(0.65),
});

/** The camera a scene is seen through, looking along the entity's -Z. A scene uses the first one it has. */
export const Camera3DLens = defineTable('Camera3DLens', {
  fov: t.range(1, 179, 60),
  near: t.f32(0.05),
  far: t.f32(700),
});

export const PointLight3D = defineTable('PointLight3D', {
  color: t.str('#ffffff'),
  intensity: t.f32(1),
  /** Distance at which the light has faded out. */
  reach: t.f32(10),
});

/** A shape one unit across, sized by the scale of the entity's Transform. */
export const Mesh3D = defineTable('Mesh3D', {
  /** `box`, `sphere`, `cylinder` or `plane`. */
  shape: t.str('box'),
  color: t.str('#ffffff'),
  opacity: t.range(0, 1, 1),
  roughness: t.range(0, 1, 0.9),
  metalness: t.range(0, 1, 0),
  emissive: t.str('#000000'),
  emissiveIntensity: t.f32(1),
});

/** Every component `SceneView3D` draws, for `defineGame({ tables })`. */
export const sceneTables3D: readonly TableDef<any>[] = [Environment3D, Camera3DLens, PointLight3D, Mesh3D];

const SHAPES: Readonly<Record<string, () => Geometry3D>> = {
  box: () => boxGeometry3D(1, 1, 1),
  sphere: () => sphereGeometry3D(0.5, 24, 16),
  cylinder: () => cylinderGeometry3D(0.5, 0.5, 1, 24),
  plane: () => planeGeometry3D(1, 1),
};

/** Reads a `#rrggbb` color. Throws for anything else, so that a mistyped color in a scene does not go unseen. */
export function parseHexColor3D(color: string): Color3Tuple {
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`"${color}" is not a #rrggbb color`);
  return hexToRgb3D(Number.parseInt(color.slice(1), 16));
}

/** Keeps `scene` and `camera` in step with the drawing components of a `WorldStore`. Call `sync` before each render. */
export class SceneView3D {
  readonly scene = new Scene3D();
  readonly camera = new PerspectiveCamera3D();

  private readonly store: WorldStore;
  private readonly geometries = new Map<string, Geometry3D>();
  private readonly meshes = new Map<EntityId, MeshNode3D>();
  private readonly lights = new Map<EntityId, PointLightNode3D>();
  private readonly pose = new Node3D();
  private readonly seenTicks = new Map<string, number>();

  constructor(store: WorldStore) {
    this.store = store;
  }

  sync(): void {
    if (this.changed(Environment3D)) this.applyEnvironment();
    this.syncNodes<InferRow<typeof Mesh3D.schema>, MeshNode3D>(Mesh3D, this.meshes, (row, before) => {
      const geometry = this.geometryNamed(row.shape);
      const node = before ?? new MeshNode3D(geometry, new Material3D({ kind: 'standard' }));
      const { material } = node;
      node.geometry = geometry;
      material.color = parseHexColor3D(row.color);
      material.opacity = row.opacity;
      material.transparent = row.opacity < 1;
      material.roughness = row.roughness;
      material.metalness = row.metalness;
      material.emissive = parseHexColor3D(row.emissive);
      material.emissiveIntensity = row.emissiveIntensity;
      return node;
    });
    this.syncNodes<InferRow<typeof PointLight3D.schema>, PointLightNode3D>(PointLight3D, this.lights, (row, before) => {
      const node = before ?? new PointLightNode3D();
      node.color = parseHexColor3D(row.color);
      node.intensity = row.intensity;
      node.reach = row.reach;
      return node;
    });
    this.syncCamera();
  }

  /** Whether a table changed since the last time this was asked. */
  private changed(def: TableDef<any>): boolean {
    const tick = this.store.getChangedTick(def);
    // A table can change again within the tick it was last seen at.
    if (this.seenTicks.get(def.name) === tick && tick !== this.store.tick) return false;
    this.seenTicks.set(def.name, tick);
    return true;
  }

  private applyEnvironment(): void {
    const table = this.store.table(Environment3D);
    const env = table.count > 0 ? table.get(table.entities[0]!) : null;
    if (!env) return;
    const { scene } = this;
    scene.backgroundColor = [...parseHexColor3D(env.background), 1];
    scene.fog =
      env.fogFar > 0 ? { color: parseHexColor3D(env.fogColor), near: env.fogNear, far: env.fogFar } : null;
    const length = Math.hypot(env.sunX, env.sunY, env.sunZ) || 1;
    scene.sunDirection = [env.sunX / length, env.sunY / length, env.sunZ / length];
    scene.sunColor = parseHexColor3D(env.sunColor);
    scene.sunIntensity = env.sunIntensity;
    scene.skyLightColor = parseHexColor3D(env.skyLight);
    scene.groundLightColor = parseHexColor3D(env.groundLight);
    scene.ambientIntensity = env.ambientIntensity;
  }

  private syncNodes<Row extends object, N extends Node3D>(
    def: TableDef<any>,
    nodes: Map<EntityId, N>,
    apply: (row: Row, node: N | undefined) => N,
  ): void {
    const table = this.store.table(def);
    if (this.changed(def)) {
      for (const [entity, node] of nodes) {
        if (table.has(entity)) continue;
        node.removeFromParent();
        nodes.delete(entity);
      }
      for (let i = 0; i < table.count; i++) {
        const entity = table.entities[i]!;
        const before = nodes.get(entity);
        const node = apply(table.get(entity) as Row, before);
        if (before) continue;
        node.matrixAutoUpdate = false;
        nodes.set(entity, node);
        this.scene.add(node);
      }
    }
    for (const [entity, node] of nodes) getWorldMatrix(this.store, entity, node.worldMatrix);
  }

  private syncCamera(): void {
    const table = this.store.table(Camera3DLens);
    if (table.count === 0) return;
    const entity = table.entities[0]!;
    // A game may zoom the camera, so the lens is set only when the scene's own changes.
    if (this.changed(Camera3DLens)) {
      const lens = table.get(entity)!;
      this.camera.fovDeg = lens.fov;
      this.camera.near = lens.near;
      this.camera.far = lens.far;
      this.camera.updateProjectionMatrix();
    }
    getWorldMatrix(this.store, entity, this.pose.worldMatrix);
    this.camera.setPosition(...this.pose.getWorldPosition());
    this.camera.setQuaternion(...this.pose.getWorldQuaternion());
  }

  private geometryNamed(shape: string): Geometry3D {
    const known = this.geometries.get(shape);
    if (known) return known;
    const create = Object.hasOwn(SHAPES, shape) ? SHAPES[shape] : undefined;
    if (!create) throw new Error(`Mesh3D has no shape "${shape}". Shapes: ${Object.keys(SHAPES).join(', ')}`);
    const geometry = create();
    this.geometries.set(shape, geometry);
    return geometry;
  }
}
