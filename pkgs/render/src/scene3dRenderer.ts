/**
 * Draws a `Scene3D` graph: culls and sorts its nodes, then runs `Scene3DPass` in a `RenderGraph`.
 */

import { beginSpan, endSpan, GpuTextureUsage, registerSpan, type GpuDevice, type GpuTextureHandle } from '@periberri/hal';
import type { Geometry3D, Vec3Tuple } from './geometry3d.ts';
import type { GpuImage } from './gpuImage.ts';
import { RenderGraph } from './graph.ts';
import {
  isKind,
  type InstancedMeshNode3D,
  type LineSegmentsNode3D,
  type Material3D,
  type MeshNode3D,
  type Node3D,
  type PerspectiveCamera3D,
  type PointLightNode3D,
  type Scene3D,
  type SpriteNode3D,
} from './scene3d.ts';
import {
  createScene3DAttachments,
  destroyScene3DAttachments,
  MAX_POINT_LIGHTS,
  Scene3DPass,
  type DrawableNode3D,
  type Scene3DAttachments,
  type Scene3DDrawLists,
  type Scene3DFrame,
} from './scene3dPass.ts';

export interface Scene3DRenderStats {
  frame: number;
  drawCalls: number;
  triangles: number;
  lines: number;
  instances: number;
  sprites: number;
  culled: number;
  skyDraws: number;
  opaqueDraws: number;
  translucentDraws: number;
  xrayDraws: number;
}

export interface Scene3DRendererOptions {
  /** Draws with 4x multisampling. Defaults to true. */
  readonly antialias?: boolean;
}

interface RenderTargetEntry {
  readonly image: { texture: GpuTextureHandle; width: number; height: number };
  attachments: Scene3DAttachments;
}

interface TranslucentItem {
  readonly node: DrawableNode3D;
  readonly depthSq: number;
}

function pixelSize(value: number): number {
  return Math.max(1, Math.floor(value));
}

function distanceSq(a: Vec3Tuple, b: Vec3Tuple): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function countTriangles(geometry: Geometry3D): number {
  const total = geometry.indices ? geometry.indices.length : geometry.vertexCount;
  const available = Math.max(0, total - geometry.drawStart);
  return Math.floor(Math.min(geometry.drawCount ?? available, available) / 3);
}

function isXray(material: Material3D): boolean {
  return !material.depthTest || material.kind === 'xray';
}

function isTranslucent(material: Material3D): boolean {
  return (
    material.kind === 'physicalGlass' || material.transparent || material.opacity < 1 || !material.depthWrite
  );
}

/** A scene as a game last drew it to the surface. */
export interface SurfaceDraw {
  readonly renderer: Scene3DRenderer;
  readonly scene: Scene3D;
  readonly camera: PerspectiveCamera3D;
}

const MATRICES_SPAN = registerSpan('scene3d matrices');
const COLLECT_SPAN = registerSpan('scene3d collect');

let lastSurfaceDraw: SurfaceDraw | null = null;

/** What was last drawn to the surface, or `null` before that. Studio's preview draws it again from another camera. */
export function getLastSurfaceDraw(): SurfaceDraw | null {
  return lastSurfaceDraw;
}

export class Scene3DRenderer {
  readonly stats: Scene3DRenderStats = {
    frame: 0,
    drawCalls: 0,
    triangles: 0,
    lines: 0,
    instances: 0,
    sprites: 0,
    culled: 0,
    skyDraws: 0,
    opaqueDraws: 0,
    translucentDraws: 0,
    xrayDraws: 0,
  };

  private readonly pass: Scene3DPass;
  private graph: RenderGraph | null = null;
  private width = 960;
  private height = 540;
  private readonly targets = new Map<GpuImage, RenderTargetEntry>();

  constructor(options: Scene3DRendererOptions = {}) {
    this.pass = new Scene3DPass((options.antialias ?? true) ? 4 : 1);
  }

  /** True until `attachGpu` is called. `render` then only runs the scene hooks and updates `stats`. */
  get isHeadless(): boolean {
    return this.graph === null;
  }

  /** Starts drawing to the surface of `gpu`. The caller keeps ownership and destroys `gpu` after `dispose`. */
  attachGpu(gpu: GpuDevice): void {
    if (this.graph) throw new Error('Scene3DRenderer already has a GpuDevice');
    this.graph = new RenderGraph(gpu, { enableDepth: false });
    this.graph.addPass(this.pass);
    this.graph.resize(this.width, this.height);
  }

  setSize(width: number, height: number): void {
    this.width = pixelSize(width);
    this.height = pixelSize(height);
    this.graph?.resize(this.width, this.height);
  }

  /**
   * Draws `scene` to the surface and presents it.
   * With `target` from `createRenderTarget`, draws into that texture at its size instead, without presenting,
   * and gives `camera` back the aspect it had.
   * Each call is one submit and counts as one frame in `stats`, and runs the `onBeforeRender` hooks again.
   */
  render(scene: Scene3D, camera: PerspectiveCamera3D, target?: GpuImage): Scene3DRenderStats {
    if (target === undefined) {
      lastSurfaceDraw = { renderer: this, scene, camera };
      const frame = this.updateMatricesAndCollect(scene, camera, this.width / this.height);
      if (this.graph) {
        this.pass.setFrame(frame);
        this.graph.renderFrame();
      }
      return this.stats;
    }
    const entry = this.targetEntry(target);
    const aspect = camera.aspect;
    const frame = this.updateMatricesAndCollect(scene, camera, entry.image.width / entry.image.height);
    this.drawIntoTarget(this.requireGpu(), { ...frame, attachments: entry.attachments }, entry.image);
    // The pass reads the camera's matrices while it records, so they change back only afterwards
    camera.aspect = aspect;
    camera.updateCameraMatrices();
    return this.stats;
  }

  /**
   * Creates a texture for `render` to draw into, with its own depth buffer.
   * The picture is opaque, in `gpu.preferredFormat`, and its first row is the top.
   * The renderer owns it until `destroyRenderTarget` or `dispose`.
   */
  createRenderTarget(width: number, height: number): GpuImage {
    const entry = this.allocateTarget(this.requireGpu(), width, height);
    this.targets.set(entry.image, entry);
    return entry.image;
  }

  /**
   * Gives `target` a new size. Its texture is replaced in place, and the old one is destroyed.
   * `GpuGuiRenderer` reads `target.texture` every frame, so a target handed to it needs nothing more.
   */
  resizeRenderTarget(target: GpuImage, width: number, height: number): void {
    const entry = this.targetEntry(target);
    if (entry.image.width === pixelSize(width) && entry.image.height === pixelSize(height)) return;
    const gpu = this.requireGpu();
    const next = this.allocateTarget(gpu, width, height);
    this.releaseTarget(gpu, entry);
    // The caller keeps the same object, so it takes the new texture and size in place
    Object.assign(entry.image, next.image);
    entry.attachments = next.attachments;
  }

  /** Destroys the texture of `target`. Calling it again does nothing. */
  destroyRenderTarget(target: GpuImage): void {
    const entry = this.targets.get(target);
    if (!entry) return;
    this.releaseTarget(this.requireGpu(), entry);
    this.targets.delete(target);
  }

  dispose(): void {
    if (lastSurfaceDraw?.renderer === this) lastSurfaceDraw = null;
    if (!this.graph) return;
    for (const target of [...this.targets.keys()]) this.destroyRenderTarget(target);
    // The graph destroys the pass only after drawing a frame with it, and a second destroy does nothing
    this.pass.destroy(this.graph.gpu);
    this.graph.destroy();
    this.graph = null;
  }

  /** Updates the camera and the world, runs the hooks, and sorts the nodes for one draw. */
  private updateMatricesAndCollect(scene: Scene3D, camera: PerspectiveCamera3D, aspect: number): Scene3DFrame {
    beginSpan(MATRICES_SPAN);
    scene.updateMatrixWorld();
    camera.aspect = aspect;
    camera.updateCameraMatrices();
    endSpan(MATRICES_SPAN);
    beginSpan(COLLECT_SPAN);
    const cameraPos = camera.getWorldPosition();
    const lists = this.collect(scene, camera, cameraPos);
    this.recordStats(lists);
    endSpan(COLLECT_SPAN);
    return { scene, camera, cameraPos, lists };
  }

  /** Runs the pass outside the graph, which would draw to the surface. */
  private drawIntoTarget(gpu: GpuDevice, frame: Scene3DFrame, image: GpuImage): void {
    this.pass.setup(gpu);
    this.pass.setFrame(frame);
    const encoder = gpu.createCommandEncoder();
    const cleanups: (() => void)[] = [];
    this.pass.execute({
      gpu,
      encoder,
      targetTexture: image.texture,
      depthTexture: null,
      width: image.width,
      height: image.height,
      frameIndex: this.stats.frame,
      dt: 0,
      resources: this.requireGraph().resources,
      clearedTargets: new Set(),
      afterSubmit: (run) => cleanups.push(run),
    });
    gpu.submit([encoder.finish()]);
    for (const run of cleanups) run();
  }

  private requireGraph(): RenderGraph {
    if (!this.graph) throw new Error('Scene3DRenderer needs attachGpu before it has render targets');
    return this.graph;
  }

  private requireGpu(): GpuDevice {
    return this.requireGraph().gpu;
  }

  private targetEntry(target: GpuImage): RenderTargetEntry {
    const entry = this.targets.get(target);
    if (!entry) throw new Error('The render target was destroyed or belongs to another Scene3DRenderer');
    return entry;
  }

  /** Creates a target texture and attachments of the same size. */
  private allocateTarget(gpu: GpuDevice, width: number, height: number): RenderTargetEntry {
    const w = pixelSize(width);
    const h = pixelSize(height);
    // The pass's pipelines are built for the surface format
    const texture = gpu.createTexture({
      label: 'scene-3d:render-target',
      width: w,
      height: h,
      format: gpu.preferredFormat,
      usage: GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.TEXTURE_BINDING,
    });
    return {
      image: { texture, width: w, height: h },
      attachments: createScene3DAttachments(gpu, w, h, this.pass.sampleCount),
    };
  }

  private releaseTarget(gpu: GpuDevice, entry: RenderTargetEntry): void {
    gpu.destroyTexture(entry.image.texture);
    destroyScene3DAttachments(gpu, entry.attachments);
  }

  /** Walks the graph, runs `onBeforeRender` hooks, culls, and sorts nodes into draw lists. */
  private collect(scene: Scene3D, camera: PerspectiveCamera3D, cameraPos: Vec3Tuple): Scene3DDrawLists {
    const sky: MeshNode3D[] = [];
    const opaque: DrawableNode3D[] = [];
    const lines: LineSegmentsNode3D[] = [];
    const translucent: TranslucentItem[] = [];
    const outlined: (MeshNode3D | InstancedMeshNode3D)[] = [];
    const xray: DrawableNode3D[] = [];
    const xrayLines: LineSegmentsNode3D[] = [];
    const pointLights: PointLightNode3D[] = [];
    let culled = 0;

    const addDrawable = (node: DrawableNode3D, center: Vec3Tuple): void => {
      if (node.kind !== 'sprite' && node.outlineColor !== null) outlined.push(node);
      if (isXray(node.material)) xray.push(node);
      else if (isTranslucent(node.material)) translucent.push({ node, depthSq: distanceSq(center, cameraPos) });
      else opaque.push(node);
    };

    const visitSprite = (node: SpriteNode3D): void => {
      const center = node.getWorldPosition();
      if (node.frustumCulled && node.material.depthTest) {
        const [sx, sy] = node.getWorldScale();
        if (!camera.intersectsSphere(center, Math.hypot(sx, sy) * 0.5)) {
          culled++;
          return;
        }
      }
      addDrawable(node, center);
    };

    const visitMesh = (node: MeshNode3D): void => {
      if (node.geometry.vertexCount === 0) return;
      if (node.material.kind === 'sky') {
        sky.push(node);
        return;
      }
      const sphere = node.geometry.boundingSphere();
      const center = node.localToWorld(sphere.center);
      if (node.frustumCulled && node.material.depthTest && node.kind !== 'skinnedMesh') {
        const scale = Math.max(...node.getWorldScale().map(Math.abs));
        if (!camera.intersectsSphere(center, sphere.radius * scale)) {
          culled++;
          return;
        }
      }
      addDrawable(node, center);
    };

    const visit = (node: Node3D): void => {
      if (!node.visible) return;
      node.onBeforeRender?.();
      if (isKind(node, 'pointLight')) {
        if (node.intensity > 0 && node.reach > 0) pointLights.push(node);
      } else if (isKind(node, 'lines')) {
        if ((node.drawVertexCount ?? Math.floor(node.positions.length / 3)) >= 2) {
          (isXray(node.material) ? xrayLines : lines).push(node);
        }
      } else if (isKind(node, 'sprite')) {
        visitSprite(node);
      } else if (isKind(node, 'instancedMesh')) {
        if (node.count > 0 && node.geometry.vertexCount > 0) addDrawable(node, node.getWorldPosition());
      } else if (isKind(node, 'mesh') || isKind(node, 'skinnedMesh')) {
        visitMesh(node);
      }
      const { children } = node;
      for (let i = 0; i < children.length; i++) visit(children[i]!);
    };
    visit(scene);

    this.stats.culled = culled;
    opaque.sort((a, b) => a.renderOrder - b.renderOrder);
    // Back to front within each renderOrder
    translucent.sort((a, b) => a.node.renderOrder - b.node.renderOrder || b.depthSq - a.depthSq);
    xray.sort((a, b) => a.renderOrder - b.renderOrder);
    if (pointLights.length > MAX_POINT_LIGHTS) {
      pointLights.sort(
        (a, b) => distanceSq(a.getWorldPosition(), cameraPos) - distanceSq(b.getWorldPosition(), cameraPos),
      );
      pointLights.length = MAX_POINT_LIGHTS;
    }
    return {
      sky,
      opaque,
      lines,
      translucent: translucent.map(({ node }) => node),
      outlined,
      xray,
      xrayLines,
      pointLights,
    };
  }

  private recordStats(lists: Scene3DDrawLists): void {
    const { stats } = this;
    stats.frame++;
    stats.skyDraws = lists.sky.length;
    stats.opaqueDraws = lists.opaque.length;
    stats.translucentDraws = lists.translucent.length;
    // Each outlined node draws a stencil mask and a rim
    stats.xrayDraws = lists.outlined.length * 2 + lists.xray.length + lists.xrayLines.length;
    stats.drawCalls =
      stats.skyDraws + stats.opaqueDraws + lists.lines.length + stats.translucentDraws + stats.xrayDraws;

    stats.lines = 0;
    for (const node of [...lists.lines, ...lists.xrayLines]) {
      stats.lines += Math.floor((node.drawVertexCount ?? Math.floor(node.positions.length / 3)) / 2);
    }
    stats.triangles = 0;
    stats.instances = 0;
    stats.sprites = 0;
    const { sky, opaque, translucent, outlined, xray } = lists;
    for (const drawables of [sky, opaque, translucent, outlined, outlined, xray]) {
      for (const node of drawables) {
        if (node.kind === 'sprite') {
          stats.sprites++;
          stats.triangles += 2;
        } else if (node.kind === 'instancedMesh') {
          const count = Math.min(node.count, node.maxCount);
          stats.instances += count;
          stats.triangles += countTriangles(node.geometry) * count;
        } else {
          stats.triangles += countTriangles(node.geometry);
        }
      }
    }
  }
}
