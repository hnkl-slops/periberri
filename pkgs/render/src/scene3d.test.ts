import { HeadlessGpuDevice, type GpuPipelineDesc, type GpuTextureHandle } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import {
  CatmullRomCurve3D,
  Geometry3D,
  InstancedMeshNode3D,
  LineSegmentsNode3D,
  Material3D,
  MeshNode3D,
  Node3D,
  PerspectiveCamera3D,
  PointLightNode3D,
  Scene3D,
  Scene3DRenderer,
  SkinnedMeshNode3D,
  SpriteNode3D,
  Texture3D,
  bakeStaticAoAtlas,
  boxGeometry3D,
  capsuleGeometry3D,
  circleGeometry3D,
  composeMatrix43D,
  cylinderGeometry3D,
  edgesGeometry3D,
  icosahedronGeometry3D,
  latheGeometry3D,
  loftGeometry3D,
  mergeGeometries3D,
  mergeVertices3D,
  planeGeometry3D,
  screenPointOnNodePlane3D,
  quatFromAxisAngle3D,
  ringGeometry3D,
  sphereGeometry3D,
  stadiumRing3D,
  superellipseBlob3D,
  superellipseRing3D,
  sweepRibsGeometry3D,
  toCreasedNormals3D,
  tubeGeometry3D,
  worldBoxGeometry3D,
  type AoBox,
  type AoCapsule,
  type AoMovingBox,
  type Vec3Tuple,
} from './index.ts';

/**
 * Computes the geometric outward alignment ratio of a closed convex/star-shaped mesh
 * relative to `originFn(triCentroid)`: fraction of non-degenerate triangles whose
 * right-handed CCW face normal `(B - A) x (C - A)` points away from the reference interior point,
 * AND whose stored vertex normals align with the outward face normal.
 */
function verifyOutwardNormals(
  geom: Geometry3D,
  interiorPointFn: (cx: number, cy: number, cz: number) => Vec3Tuple = () => [0, 0, 0],
): { triCount: number; faceOutwardRatio: number; vertexNormalAlignRatio: number } {
  const pos = geom.positions;
  const nrm = geom.normals;
  const idx = geom.indices;
  const totalCorners = idx ? idx.length : geom.vertexCount;
  let triCount = 0;
  let outwardFaces = 0;
  let alignedVertNormals = 0;

  for (let t = 0; t + 2 < totalCorners; t += 3) {
    const ia = idx ? idx[t]! : t;
    const ib = idx ? idx[t + 1]! : t + 1;
    const ic = idx ? idx[t + 2]! : t + 2;

    const ax = pos[ia * 3]!, ay = pos[ia * 3 + 1]!, az = pos[ia * 3 + 2]!;
    const bx = pos[ib * 3]!, by = pos[ib * 3 + 1]!, bz = pos[ib * 3 + 2]!;
    const cx = pos[ic * 3]!, cy = pos[ic * 3 + 1]!, cz = pos[ic * 3 + 2]!;

    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 <= 1e-9) continue;

    triCount++;
    const mx = (ax + bx + cx) / 3;
    const my = (ay + by + cy) / 3;
    const mz = (az + bz + cz) / 3;
    const ref = interiorPointFn(mx, my, mz);
    const rx = mx - ref[0];
    const ry = my - ref[1];
    const rz = mz - ref[2];
    if (nx * rx + ny * ry + nz * rz > 0) {
      outwardFaces++;
    }

    const vnx = nrm[ia * 3]! + nrm[ib * 3]! + nrm[ic * 3]!;
    const vny = nrm[ia * 3 + 1]! + nrm[ib * 3 + 1]! + nrm[ic * 3 + 1]!;
    const vnz = nrm[ia * 3 + 2]! + nrm[ib * 3 + 2]! + nrm[ic * 3 + 2]!;
    if (nx * vnx + ny * vny + nz * vnz > 0) {
      alignedVertNormals++;
    }
  }

  return {
    triCount,
    faceOutwardRatio: triCount > 0 ? outwardFaces / triCount : 0,
    vertexNormalAlignRatio: triCount > 0 ? alignedVertNormals / triCount : 0,
  };
}

describe('Geometry3D & Parametric Builders', () => {
  it('verifies outward CCW right-handed face & vertex normals across all parametric builders', () => {
    // 1. worldBoxGeometry3D (off-center box!)
    const wBox = worldBoxGeometry3D([2, -1, 4], [6, 3, 9]);
    const wBoxCheck = verifyOutwardNormals(wBox, () => [4, 1, 6.5]);
    expect(wBoxCheck.triCount).toBe(12);
    expect(wBoxCheck.faceOutwardRatio).toBe(1);
    expect(wBoxCheck.vertexNormalAlignRatio).toBe(1);

    // 2. boxGeometry3D & icosahedronGeometry3D & cylinderGeometry3D
    const boxCheck = verifyOutwardNormals(boxGeometry3D(2, 3, 4));
    expect(boxCheck.faceOutwardRatio).toBe(1);
    expect(boxCheck.vertexNormalAlignRatio).toBe(1);

    const icoCheck = verifyOutwardNormals(icosahedronGeometry3D(1.5, 1));
    expect(icoCheck.triCount).toBe(80);
    expect(icoCheck.faceOutwardRatio).toBe(1);
    expect(icoCheck.vertexNormalAlignRatio).toBe(1);

    const cylCheck = verifyOutwardNormals(cylinderGeometry3D(0.7, 1.1, 2.4, 16, false));
    expect(cylCheck.faceOutwardRatio).toBe(1);
    expect(cylCheck.vertexNormalAlignRatio).toBe(1);

    // 3. sphereGeometry3D
    const sphereCheck = verifyOutwardNormals(sphereGeometry3D(2.0, 20, 12));
    expect(sphereCheck.triCount).toBeGreaterThan(200);
    expect(sphereCheck.faceOutwardRatio).toBe(1);
    expect(sphereCheck.vertexNormalAlignRatio).toBe(1);

    // 4. capsuleGeometry3D
    const cap = capsuleGeometry3D(0.4, 1.2, 5, 16);
    const capCheck = verifyOutwardNormals(cap, (_x, y) => [0, Math.max(-0.6, Math.min(0.6, y)), 0]);
    expect(capCheck.faceOutwardRatio).toBe(1);
    expect(capCheck.vertexNormalAlignRatio).toBe(1);
    const capBounds = cap.boundingSphere();
    expect(capBounds.radius).toBeCloseTo(1.0, 2);

    // 5. latheGeometry3D (open bottom-to-top vase/dome profile + closed torus/tyre profile)
    const domeLathe = latheGeometry3D(
      [
        [0, -1],
        [0.8, -0.6],
        [1.0, 0],
        [0.7, 0.7],
        [0, 1],
      ],
      24,
    );
    const latheCheck = verifyOutwardNormals(domeLathe);
    expect(latheCheck.faceOutwardRatio).toBe(1);
    expect(latheCheck.vertexNormalAlignRatio).toBe(1);

    const tyreRing = superellipseRing3D(0.2, 0.15, 0, 0.6, 16).map(
      ([x, y]): [number, number] => [0.6 + x, y],
    );
    tyreRing.push(tyreRing[0]!);
    const tyreLathe = latheGeometry3D(tyreRing, 22);
    const tyreCheck = verifyOutwardNormals(tyreLathe, (mx, _my, mz) => {
      const len = Math.hypot(mx, mz) || 1;
      return [(mx / len) * 0.6, 0, (mz / len) * 0.6];
    });
    expect(tyreCheck.faceOutwardRatio).toBe(1);
    expect(tyreCheck.vertexNormalAlignRatio).toBe(1);

    // 6. tubeGeometry3D along CatmullRomCurve3D
    const curve = new CatmullRomCurve3D(
      [
        [0, 0, -2],
        [1, 0.5, 0],
        [0, 1, 2],
      ],
      false,
      'centripetal',
    );
    const tube = tubeGeometry3D(curve, 24, 0.25, 10, false);
    const tubeCheck = verifyOutwardNormals(tube, (mx, my, mz) => {
      // Find nearest curve sample as spine interior reference
      let best: Vec3Tuple = [0, 0, 0];
      let bestD2 = Infinity;
      for (let s = 0; s <= 48; s++) {
        const pt = curve.getPoint(s / 48);
        const d2 = (pt[0] - mx) ** 2 + (pt[1] - my) ** 2 + (pt[2] - mz) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = pt;
        }
      }
      return best;
    });
    expect(tubeCheck.faceOutwardRatio).toBe(1);
    expect(tubeCheck.vertexNormalAlignRatio).toBe(1);

    // 7. stadiumRing3D + loftGeometry3D
    const stadiumLoft = loftGeometry3D([
      stadiumRing3D(1.5, 0.8, 0, 12, 4),
      stadiumRing3D(1.5, 0.9, 0.6, 12, 4),
      stadiumRing3D(1.4, 0.7, 1.2, 12, 4),
    ]);
    const stadiumCheck = verifyOutwardNormals(stadiumLoft, (_mx, my, mz) => [
      0,
      my,
      Math.max(-1.4, Math.min(1.4, mz)),
    ]);
    expect(stadiumCheck.faceOutwardRatio).toBe(1);
    expect(stadiumCheck.vertexNormalAlignRatio).toBe(1);

    // 8. superellipseBlob3D
    const blob = superellipseBlob3D([1.2, 0.8, 1.6], 0.45, 20, 12);
    const blobCheck = verifyOutwardNormals(blob);
    expect(blobCheck.faceOutwardRatio).toBe(1);
    expect(blobCheck.vertexNormalAlignRatio).toBe(1);

    // 9. sweepRibsGeometry3D
    const swept = sweepRibsGeometry3D(
      [
        { at: [0, 0, -1.8], across: 0.0, up: 0.0 },
        { at: [0, 0.1, -1.0], across: 0.7, up: 0.5 },
        { at: [0, 0.3, 0.4], across: 0.85, up: 0.65 },
        { at: [0, 0.2, 1.6], across: 0.5, up: 0.4 },
        { at: [0, 0.15, 2.0], across: 0.0, up: 0.0 },
      ],
      6,
      20,
      0.6,
    );
    const sweptCheck = verifyOutwardNormals(swept, (_mx, _my, mz) => [0, 0.2, mz * 0.8]);
    expect(sweptCheck.faceOutwardRatio).toBe(1);
    expect(sweptCheck.vertexNormalAlignRatio).toBe(1);

    // 10. 2D XY builders (+Z normal)
    for (const g2d of [
      planeGeometry3D(2, 1),
      circleGeometry3D(1.5, 16),
      ringGeometry3D(0.8, 1.2, 24),
    ]) {
      for (let i = 0; i < g2d.vertexCount; i++) {
        expect(g2d.normals[i * 3 + 2]).toBeCloseTo(1, 5);
      }
    }
  });

  it('computes world-meter UVs, bakeStaticAoAtlas faceAoUvs, and crisp 12-edge outlines on worldBoxGeometry3D', () => {
    const boxes: AoBox[] = [
      { min: [-5, 0, -4], max: [5, 0.5, 4] }, // floor: 10m x 0.5m x 8m
      { min: [-1, 0.5, -1], max: [1, 3.5, 1] }, // pillar sitting on floor: 2m x 3m x 2m
    ];
    const baked = bakeStaticAoAtlas(boxes, { density: 4, width: 256, maxHeight: 256, rays: 16 });

    const floorGeom = worldBoxGeometry3D(boxes[0]!.min, boxes[0]!.max, baked.faceUvs, 0);
    const pillarGeom = worldBoxGeometry3D(boxes[1]!.min, boxes[1]!.max, baked.faceUvs, 48);

    // Check metric UVs on floor:
    // Face 0 (+X): spans Z (8m) by Y (0.5m)
    expect(floorGeom.uvs[0 * 8 + 6]).toBeCloseTo(8, 5);
    expect(floorGeom.uvs[0 * 8 + 7]).toBeCloseTo(0.5, 5);
    // Face 2 (+Y): spans X (10m) by Z (8m)
    expect(floorGeom.uvs[2 * 8 + 6]).toBeCloseTo(10, 5);
    expect(floorGeom.uvs[2 * 8 + 7]).toBeCloseTo(8, 5);
    // Face 4 (+Z): spans X (10m) by Y (0.5m)
    expect(floorGeom.uvs[4 * 8 + 6]).toBeCloseTo(10, 5);
    expect(floorGeom.uvs[4 * 8 + 7]).toBeCloseTo(0.5, 5);

    // Check AO UVs on floor +Y face (faceIndex = 2, occluded by pillar so baked into non-zero rect)
    expect(floorGeom.aoUvs).toBeDefined();
    for (let k = 0; k < 48; k++) {
      expect(floorGeom.aoUvs![k]).toBeCloseTo(baked.faceUvs[k]!, 6);
      expect(pillarGeom.aoUvs![k]).toBeCloseTo(baked.faceUvs[48 + k]!, 6);
    }
    // Floor +Y face corners span a non-degenerate UV rectangle in the baked atlas
    const u0 = floorGeom.aoUvs![2 * 8 + 0]!;
    const v0 = floorGeom.aoUvs![2 * 8 + 1]!;
    const u1 = floorGeom.aoUvs![2 * 8 + 6]!;
    const v1 = floorGeom.aoUvs![2 * 8 + 7]!;
    expect(u1).toBeGreaterThan(u0);
    expect(v1).toBeGreaterThan(v0);

    // Sample center of floor +Y face in baked AO data: must be darkened (< 255) under the pillar!
    const midTx = Math.round(((u0 + u1) * 0.5) * baked.width - 0.5);
    const midTy = Math.round(((v0 + v1) * 0.5) * baked.height - 0.5);
    expect(baked.data[midTy * baked.width + midTx]!).toBeLessThan(250);

    // Merge boxes & extract crisp sharp edges (12 edges per box = 24 vertices = 72 floats)
    const edges = edgesGeometry3D(pillarGeom);
    expect(edges.length).toBe(12 * 6);

    const merged = mergeGeometries3D([floorGeom, pillarGeom]);
    expect(merged.vertexCount).toBe(48);
    expect(merged.aoUvs?.length).toBe(96);

    // Creased normals keep 90-degree box corners crisp while smoothing shallow creases
    const creased = toCreasedNormals3D(pillarGeom, (40 * Math.PI) / 180);
    expect(creased.vertexCount).toBe(36);

    // In-place fold of vertices increments version
    const prevVersion = merged.version;
    merged.positions[0] = 0;
    merged.positions[1] = -1000;
    merged.positions[2] = 0;
    merged.markPositionsDirty();
    expect(merged.version).toBe(prevVersion + 1);
  });

  it('maintains outward winding under negative mirror scaling and applyMatrix4', () => {
    const g = boxGeometry3D(2, 2, 2).scale(-1, 1, 1).translate(3, 0, 0);
    const check = verifyOutwardNormals(g, () => [3, 0, 0]);
    expect(check.faceOutwardRatio).toBe(1);
    expect(check.vertexNormalAlignRatio).toBe(1);

    const welded = mergeVertices3D(g.toNonIndexed());
    expect(welded.vertexCount).toBe(8);
  });
});

describe('Scene3D Hierarchy, Camera & Headless Renderer', () => {
  it('computes Node3D hierarchy transforms, YXZ Euler order, unit-vector quaternions, and worldToLocal', () => {
    const root = new Node3D();
    root.setPosition(10, 2, -5);
    root.rotationOrder = 'YXZ';
    root.setRotationFromEuler(0, Math.PI * 0.5, 0, 'YXZ'); // +90 deg yaw turns -Z to -X, +X to -Z

    const child = new Node3D();
    child.setPosition(0, 1, -4); // 4m ahead along local -Z -> (-4, +1, 0) offset in world
    root.add(child);
    root.updateMatrixWorld();

    const wp = child.getWorldPosition();
    expect(wp[0]).toBeCloseTo(6, 5);
    expect(wp[1]).toBeCloseTo(3, 5);
    expect(wp[2]).toBeCloseTo(-5, 5);

    const roundTrip = child.worldToLocal(wp);
    expect(roundTrip[0]).toBeCloseTo(0, 5);
    expect(roundTrip[1]).toBeCloseTo(0, 5);
    expect(roundTrip[2]).toBeCloseTo(0, 5);

    // Quaternion from unit vectors: rotate +Y (0, 1, 0) to +X (1, 0, 0)
    const limb = new Node3D();
    limb.setQuaternionFromUnitVectors([0, 1, 0], [1, 0, 0]);
    limb.updateMatrixWorld();
    const tip = limb.localToWorld([0, 2, 0]);
    expect(tip[0]).toBeCloseTo(2, 5);
    expect(tip[1]).toBeCloseTo(0, 5);
    expect(tip[2]).toBeCloseTo(0, 5);
  });

  it('projects points accurately with PerspectiveCamera3D and handles HandSway local turns without drift', () => {
    const cam = new PerspectiveCamera3D(75, 16 / 9, 0.05, 700);
    cam.setPosition(0, 2, 10);
    cam.lookAt([0, 2, 0]);
    cam.updateCameraMatrices();

    const dir = cam.getWorldDirection();
    expect(dir[0]).toBeCloseTo(0, 5);
    expect(dir[1]).toBeCloseTo(0, 5);
    expect(dir[2]).toBeCloseTo(-1, 5);

    const frontNdc = cam.projectToNdc([0, 2, 0]);
    expect(frontNdc.behind).toBe(false);
    expect(frontNdc.x).toBeCloseTo(0, 5);
    expect(frontNdc.y).toBeCloseTo(0, 5);
    expect(frontNdc.z).toBeGreaterThan(-1);
    expect(frontNdc.z).toBeLessThan(1);

    const behindNdc = cam.projectToNdc([0, 2, 20]);
    expect(behindNdc.behind).toBe(true);

    expect(cam.intersectsSphere([0, 2, 0], 1)).toBe(true);
    expect(cam.intersectsSphere([0, 2, 50], 1)).toBe(false);

    // Verify per-frame Euler assignment + rotateLocalY/rotateLocalX does not accumulate sway across frames
    for (let frame = 0; frame < 5; frame++) {
      cam.rotation[0] = 0.1;
      cam.rotation[1] = 0.3;
      cam.rotation[2] = 0;
      cam.rotateLocalY(0.02).rotateLocalX(-0.01);
      cam.updateCameraMatrices();
    }
    const dirAfter5 = cam.getWorldDirection();
    cam.setRotationFromEuler(0.1, 0.3, 0, 'YXZ');
    cam.rotateLocalY(0.02).rotateLocalX(-0.01);
    cam.updateCameraMatrices();
    const dirSingle = cam.getWorldDirection();
    expect(dirAfter5[0]).toBeCloseTo(dirSingle[0], 6);
    expect(dirAfter5[1]).toBeCloseTo(dirSingle[1], 6);
    expect(dirAfter5[2]).toBeCloseTo(dirSingle[2], 6);
  });

  it('places a camera in the nodes it is in, without working out the rest of the scene', () => {
    const scene = new Node3D();
    const car = new Node3D().setPosition(0, 1, 0);
    const other = new Node3D().setPosition(5, 0, 0);
    const camera = new PerspectiveCamera3D().setPosition(0, 0, 2);
    scene.add(car, other);
    car.add(camera);
    scene.updateMatrixWorld();

    car.setPosition(3, 1, 0);
    other.setPosition(9, 0, 0);
    camera.updateCameraMatrices();
    expect(camera.getWorldPosition()).toEqual([3, 1, 2]);
    expect(other.getWorldPosition()).toEqual([5, 0, 0]);

    car.setPosition(4, 1, 0);
    camera.lookAt([4, 1, -9]);
    expect(car.getWorldPosition()).toEqual([4, 1, 0]);
  });

  it('executes full pass traversal, culling, AO selection, and draw stats in headless Scene3DRenderer', () => {
    const renderer = new Scene3DRenderer();
    renderer.setSize(1280, 720);
    expect(renderer.isHeadless).toBe(true);

    const scene = new Scene3D();
    scene.fog = { color: [0.83, 0.89, 0.95], near: 140, far: 700 };

    // Contact occluders truncation to 16 capsules & 8 moving boxes nearest eye
    const manyCaps: AoCapsule[] = Array.from({ length: 22 }, (_, i) => ({
      ax: i * 3,
      ay: 0,
      az: 0,
      bx: i * 3,
      by: 1.7,
      bz: 0,
      radius: 0.35,
    }));
    const manyBoxes: AoMovingBox[] = Array.from({ length: 12 }, (_, i) => ({
      min: [i * 4, 0, -1],
      max: [i * 4 + 1, 2, 1],
      reach: 0.6,
    }));
    scene.setContactOccluders([0, 1.6, 0], manyCaps, manyBoxes);
    expect(scene.contactCapsules.length).toBe(16);
    expect(scene.contactBoxes.length).toBe(8);
    expect(scene.contactCapsules[0]!.ax).toBe(0);

    // 1. Sky dome
    const sky = new MeshNode3D(
      sphereGeometry3D(1, 16, 8),
      new Material3D({ kind: 'sky' }),
    );
    sky.setScaleScalar(350);
    scene.add(sky);

    // 2. Opaque stage mesh with AO texture
    const aoTex = new Texture3D({
      kind: 'r8',
      width: 2,
      height: 2,
      data: new Uint8Array([255, 200, 200, 180]),
    });
    scene.aoAtlasTexture = aoTex;
    const floor = new MeshNode3D(
      worldBoxGeometry3D([-20, -1, -20], [20, 0, 20]),
      new Material3D({ kind: 'standard', useAo: true }),
    );
    scene.add(floor);

    // 3. Out-of-frustum mesh behind camera (should be culled!)
    const behindMesh = new MeshNode3D(
      boxGeometry3D(1, 1, 1),
      new Material3D({ kind: 'standard' }),
    );
    behindMesh.setPosition(0, 2, 45);
    scene.add(behindMesh);

    // 4. Translucent physical glass pane + crisp edge lines
    const glassGeom = worldBoxGeometry3D([-2, 0, -3], [2, 3, -2.9]);
    const glass = new MeshNode3D(
      glassGeom,
      new Material3D({ kind: 'physicalGlass', opacity: 0.22 }),
    );
    const glassEdges = new LineSegmentsNode3D(
      edgesGeometry3D(glassGeom),
      new Material3D({ kind: 'line', color: [1, 1, 1], opacity: 0.75, transparent: true }),
    );
    scene.add(glass, glassEdges);

    // 5. Instanced trees
    const inst = new InstancedMeshNode3D(
      icosahedronGeometry3D(1, 0),
      new Material3D({ kind: 'standard', color: [0.95, 0.78, 0.85] }),
      3,
    );
    const m = new Float32Array(16);
    for (let i = 0; i < 3; i++) {
      composeMatrix43D(m, [i * 2 - 2, 2, -6], quatFromAxisAngle3D([0, 1, 0], i), [1, 1, 1]);
      inst.setMatrixAt(i, m);
      inst.setColorAt(i, [1, 0.9, 0.95]);
    }
    scene.add(inst);

    // 6. Camera-facing sprite & depthless X-ray tag sprite + outlined character mesh + point light + skinned mesh
    let hookCalls = 0;
    const sprite = new SpriteNode3D(
      new Material3D({ kind: 'sprite', transparent: true, depthWrite: false }),
    );
    sprite.setPosition(0, 1.5, -4);
    sprite.onBeforeRender = () => {
      hookCalls++;
    };

    const xrayTag = new SpriteNode3D(
      new Material3D({
        kind: 'sprite',
        transparent: true,
        depthTest: false,
        sizeAttenuation: false,
      }),
    );
    xrayTag.setPosition(0, 4, -8);

    const outlinedBody = new SkinnedMeshNode3D(
      capsuleGeometry3D(0.35, 1.0, 4, 10),
      new Material3D({ kind: 'standard' }),
      new Float32Array(200 * 4),
      new Float32Array(200 * 4).fill(0.25),
      2,
    );
    outlinedBody.setPosition(1, 1, -5);
    outlinedBody.outlineColor = [1, 0.2, 0.35, 1];

    const lamp = new PointLightNode3D([1, 0.9, 0.7], 2.0, 12);
    lamp.setPosition(0, 4, -4);

    scene.add(sprite, xrayTag, outlinedBody, lamp);

    const camera = new PerspectiveCamera3D(75, 16 / 9, 0.05, 700);
    camera.setPosition(0, 2, 6);
    camera.lookAt([0, 1.5, -4]);

    const stats = renderer.render(scene, camera);
    expect(hookCalls).toBe(1);
    expect(stats.culled).toBe(1); // behindMesh culled
    expect(stats.skyDraws).toBe(1);
    expect(stats.opaqueDraws).toBe(3); // floor + instanced trees + outlinedBody
    expect(stats.lines).toBe(12); // 12 edges on glass box
    expect(stats.translucentDraws).toBe(2); // glass + sprite
    expect(stats.xrayDraws).toBe(3); // 2 outline passes (stencil mask + rim) + 1 xrayTag
    expect(stats.instances).toBe(3);
    expect(stats.sprites).toBe(2);
    expect(camera.aspect).toBeCloseTo(1280 / 720, 5);
  });

  it('masks every outlined node before it draws the first rim', () => {
    const gpu = new HeadlessGpuDevice(640, 360);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    const scene = new Scene3D();
    for (const x of [-0.2, 0.2]) {
      const part = new MeshNode3D(boxGeometry3D(1, 1, 1), new Material3D());
      part.setPosition(x, 0, -3);
      part.outlineColor = [0, 1, 0, 1];
      scene.add(part);
    }
    renderer.render(scene, new PerspectiveCamera3D());
    const writesColor = gpu.submittedCommands.flatMap((command) => {
      const pipeline = command.op === 'setPipeline' ? gpu.pipelines.get(command.pipeline) : undefined;
      return pipeline?.fragmentEntryPoint === 'fs_outline' ? [pipeline.colorWriteMask !== 0] : [];
    });
    expect(writesColor.indexOf(true)).toBeGreaterThan(writesColor.lastIndexOf(false));
    expect(writesColor).toContain(false);
  });

  it('draws the bodies of one model at once, each with its own place and bones', () => {
    const gpu = new HeadlessGpuDevice(640, 360);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    const scene = new Scene3D();
    const material = new Material3D();
    const joints = new Float32Array(24 * 4);
    const weights = new Float32Array(24 * 4).fill(0.25);
    const [torso, head] = [boxGeometry3D(1, 1, 1), boxGeometry3D(0.5, 0.5, 0.5)];
    const colors: [number, number, number, number][] = [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 0, 1]];
    colors.forEach((color, i) => {
      const boneMatrices = new Float32Array(2 * 16).fill(10 + i);
      for (const geometry of [torso, head]) {
        const part = new SkinnedMeshNode3D(geometry, material, joints, weights, 2);
        part.boneMatrices = boneMatrices;
        part.outlineColor = color;
        part.setPosition(i, 0, -5);
        scene.add(part);
      }
    });
    renderer.render(scene, new PerspectiveCamera3D());

    const draws = gpu.submittedCommands.flatMap((command) => (command.op === 'drawIndexed' ? [command.instanceCount] : []));
    // Torsos and heads as they are, as masks, and as rims of the two red bodies and of the blue one.
    expect(draws.toSorted()).toEqual([1, 1, 2, 2, 3, 3, 3, 3]);
    const bones = [...gpu.buffers.values()].find(({ desc }) => desc.label === 'scene-3d:bones')!;
    const matrices = new Float32Array(bones.data.buffer);
    // Heads and torsos share their rows, of a place and two bones each. The rims need the two red bodies side by side.
    const placesAndBones = Array.from({ length: 3 }, (_, i) => [matrices[i * 48 + 12], matrices[i * 48 + 16], matrices[i * 48 + 47]]);
    expect(placesAndBones).toEqual([[0, 10, 10], [1, 11, 11], [2, 12, 12]]);
  });

  it('draws every pass through GpuDevice in order and re-uploads mutated data', () => {
    const gpu = new HeadlessGpuDevice(640, 360);
    const renderer = new Scene3DRenderer();
    renderer.setSize(640, 360);
    renderer.attachGpu(gpu);
    expect(renderer.isHeadless).toBe(false);

    const scene = new Scene3D();
    const sky = new MeshNode3D(
      sphereGeometry3D(1, 8, 6),
      new Material3D({
        kind: 'sky',
        skyUniforms: {
          zenith: [0.2, 0.4, 0.8],
          middle: [0.5, 0.7, 0.9],
          middleAt: 0.4,
          horizon: [0.85, 0.9, 0.95],
          cloud: [1, 1, 1],
          cloudShade: [0.8, 0.85, 0.9],
          cloudCover: 0.35,
          sunDirection: [-0.4, 0.8, 0.3],
          time: 1.5,
        },
      }),
    );
    const boxGeom = worldBoxGeometry3D([-1, 0, -4], [1, 2, -2]);
    const boxMesh = new MeshNode3D(
      boxGeom,
      new Material3D({
        kind: 'standard',
        map: new Texture3D({ kind: 'rgba', width: 2, height: 2, data: new Uint8Array(16).fill(255) }),
        useAo: true,
        polygonOffset: 2,
      }),
    );
    boxMesh.outlineColor = [0, 1, 0.5, 1];

    const inst = new InstancedMeshNode3D(
      planeGeometry3D(1, 1),
      new Material3D({ kind: 'basic', transparent: true, opacity: 0.8 }),
      2,
    );
    inst.billboard = true;

    const lines = new LineSegmentsNode3D(
      edgesGeometry3D(boxGeom),
      new Material3D({ kind: 'line', opacity: 0.75, transparent: true }),
    );
    scene.add(sky, boxMesh, inst, lines);

    const cam = new PerspectiveCamera3D(75, 16 / 9, 0.05, 700);
    cam.setPosition(0, 1, 3);
    cam.lookAt([0, 1, -3]);

    renderer.render(scene, cam);

    const passes = gpu.submittedCommands.filter((c) => c.op === 'beginRenderPass');
    expect(passes).toHaveLength(1);
    const color = passes[0]!.desc.colorAttachments[0]!;
    expect(gpu.textures.get(color.texture)!.desc.sampleCount).toBe(4);
    expect(color.resolveTarget).toBe(gpu.getCurrentTexture());

    const drawnPipelines = (): GpuPipelineDesc[] => {
      const drawn: GpuPipelineDesc[] = [];
      let current: GpuPipelineDesc | undefined;
      for (const command of gpu.submittedCommands) {
        if (command.op === 'setPipeline') current = gpu.pipelines.get(command.pipeline);
        if (command.op === 'draw' || command.op === 'drawIndexed') drawn.push(current!);
      }
      return drawn;
    };
    const [skyPipeline, boxPipeline, linePipeline, instPipeline, maskPipeline, rimPipeline] = drawnPipelines();
    expect(drawnPipelines()).toHaveLength(6);
    expect(skyPipeline).toMatchObject({ vertexEntryPoint: 'vs_sky', depthWriteEnabled: false });
    expect(boxPipeline).toMatchObject({ vertexEntryPoint: 'vs_mesh', depthBias: 2, depthCompare: 'less-equal' });
    expect(linePipeline).toMatchObject({ topology: 'line-list' });
    expect(instPipeline).toMatchObject({ vertexEntryPoint: 'vs_instanced', cullMode: 'none' });
    expect(instPipeline!.blend).toBeDefined();
    expect(maskPipeline).toMatchObject({ colorWriteMask: 0, stencil: { passOp: 'replace' } });
    expect(rimPipeline).toMatchObject({ fragmentEntryPoint: 'fs_outline', stencil: { compare: 'not-equal' } });
    // Every attached buffer layout stays within WebGPU's default limit
    for (const pipeline of gpu.pipelines.values()) {
      expect(pipeline.vertexBuffers!.length).toBeLessThanOrEqual(8);
    }

    const bufferData = (label: string): Float32Array => {
      const entry = [...gpu.buffers.values()].find((b) => b.desc.label === label && !b.destroyed)!;
      return new Float32Array(entry.data.buffer);
    };
    inst.setOpacityAt(0, 0.5);
    lines.positions[1] = -1000;
    lines.markPositionsDirty();
    const bufferCount = gpu.buffers.size;
    renderer.render(scene, cam);
    expect(bufferData('scene-3d:instance-colors')[3]).toBe(0.5);
    expect(bufferData('scene-3d:lines')[1]).toBe(-1000);
    expect(gpu.buffers.size).toBe(bufferCount);

    renderer.dispose();
    const swapchain = gpu.getCurrentTexture();
    expect([...gpu.buffers.values()].every((b) => b.destroyed)).toBe(true);
    expect([...gpu.textures].every(([handle, t]) => t.destroyed || handle === swapchain)).toBe(true);
  });

  it('frees the GPU copies of nodes that left the scene', () => {
    const gpu = new HeadlessGpuDevice(64, 64);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    const scene = new Scene3D();
    const camera = new PerspectiveCamera3D();
    const mesh = new MeshNode3D(boxGeometry3D(1, 1, 1), new Material3D());
    mesh.setPosition(0, 0, -5);
    scene.add(mesh);
    renderer.render(scene, camera);
    const livePositions = (): number =>
      [...gpu.buffers.values()].filter((b) => b.desc.label === 'scene-3d:positions' && !b.destroyed).length;
    expect(livePositions()).toBe(1);

    mesh.removeFromParent();
    for (let i = 0; i < 1900; i++) renderer.render(scene, camera);
    expect(livePositions()).toBe(0);

    scene.add(mesh);
    renderer.render(scene, camera);
    expect(livePositions()).toBe(1);
    renderer.dispose();
  });
});

describe('Scene3DRenderer render targets', () => {
  function boxScene(): Scene3D {
    const scene = new Scene3D();
    const mesh = new MeshNode3D(boxGeometry3D(1, 1, 1), new Material3D());
    mesh.setPosition(0, 0, -5);
    scene.add(mesh);
    return scene;
  }

  it.each([
    { antialias: true, sampleCount: 4 },
    { antialias: false, sampleCount: 1 },
  ])('draws into a texture and to the surface in one frame (antialias: $antialias)', ({ antialias, sampleCount }) => {
    const gpu = new HeadlessGpuDevice(640, 360);
    const renderer = new Scene3DRenderer({ antialias });
    renderer.setSize(640, 360);
    renderer.attachGpu(gpu);
    const target = renderer.createRenderTarget(200, 100);
    expect(gpu.textures.get(target.texture)!.desc).toMatchObject({ width: 200, height: 100, format: gpu.preferredFormat });

    const scene = boxScene();
    const camera = new PerspectiveCamera3D(60, 1.25);
    // The texture is drawn first, so the pass is set up by a frame that has no surface
    renderer.render(scene, camera, target);
    const uniforms = [...gpu.buffers.values()].find((b) => b.desc.label === 'scene-3d:scene-uniforms')!;
    const projection = new Float32Array(uniforms.data.buffer, 16 * 4, 16);
    expect(projection[5]! / projection[0]!).toBeCloseTo(2, 5);
    expect(camera.aspect).toBe(1.25);
    expect(camera.projMatrix[5]! / camera.projMatrix[0]!).toBeCloseTo(1.25, 5);
    expect([gpu.width, gpu.height]).toEqual([640, 360]);
    renderer.render(scene, camera);
    expect(camera.aspect).toBeCloseTo(640 / 360, 5);

    const passes = gpu.submittedCommands.flatMap((c) => (c.op === 'beginRenderPass' ? [c.desc] : []));
    expect(passes).toHaveLength(2);
    const output = (desc: (typeof passes)[number]) => {
      const color = desc.colorAttachments[0]!;
      return color.resolveTarget ?? color.texture;
    };
    const sizeOf = (handle: GpuTextureHandle) => {
      const { width, height, sampleCount } = gpu.textures.get(handle)!.desc;
      return [width, height, sampleCount ?? 1];
    };
    expect(output(passes[0]!)).toBe(target.texture);
    expect(sizeOf(passes[0]!.colorAttachments[0]!.texture)).toEqual([200, 100, sampleCount]);
    expect(sizeOf(passes[0]!.depthStencilAttachment!.texture)).toEqual([200, 100, sampleCount]);
    expect(output(passes[1]!)).toBe(gpu.getCurrentTexture());
    expect(sizeOf(passes[1]!.depthStencilAttachment!.texture)).toEqual([640, 360, sampleCount]);
    const draws = gpu.submittedCommands.filter((c) => c.op === 'drawIndexed' || c.op === 'draw');
    expect(draws).toHaveLength(2);
    expect(gpu.shaders.size).toBe(1);
    renderer.dispose();
  });

  it('frees every buffer when it only ever drew into a target', () => {
    const gpu = new HeadlessGpuDevice(64, 64);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    renderer.render(boxScene(), new PerspectiveCamera3D(), renderer.createRenderTarget(32, 32));
    expect(gpu.buffers.size).toBeGreaterThan(0);
    renderer.dispose();
    expect([...gpu.buffers.values()].every((b) => b.destroyed)).toBe(true);
  });

  it('shows a target as a GpuImage on a mesh drawn to the surface', () => {
    const gpu = new HeadlessGpuDevice(64, 64);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    const view = renderer.createRenderTarget(32, 16);
    const screen = new MeshNode3D(
      planeGeometry3D(1, 1),
      new Material3D({ kind: 'basic', map: new Texture3D({ kind: 'gpu', ...view }) }),
    );
    screen.setPosition(0, 0, -3);
    const scene = new Scene3D();
    scene.add(screen);
    renderer.render(boxScene(), new PerspectiveCamera3D(), view);
    renderer.render(scene, new PerspectiveCamera3D());
    const sampled = [...gpu.bindGroups.values()].flatMap((group) =>
      group.entries.flatMap((entry) => (entry.resource.type === 'texture' ? [entry.resource.texture] : [])),
    );
    expect(sampled).toContain(view.texture);
    renderer.dispose();
  });

  it('replaces the textures of a resized target and destroys them with the target or the renderer', () => {
    const gpu = new HeadlessGpuDevice(64, 64);
    const renderer = new Scene3DRenderer();
    renderer.attachGpu(gpu);
    const liveTargetTextures = () =>
      [...gpu.textures.values()]
        .filter((t) => !t.destroyed && t.desc.label?.startsWith('scene-3d:'))
        .map((t) => [t.desc.label, t.desc.width, t.desc.height]);

    const target = renderer.createRenderTarget(32.7, 0);
    expect({ ...target }).toEqual({ texture: target.texture, width: 32, height: 1 });
    const first = target.texture;
    renderer.resizeRenderTarget(target, 48, 24);
    expect(target.texture).not.toBe(first);
    expect(gpu.textures.get(first)!.destroyed).toBe(true);
    expect(liveTargetTextures()).toEqual([
      ['scene-3d:render-target', 48, 24],
      ['scene-3d:depth', 48, 24],
      ['scene-3d:color', 48, 24],
    ]);

    renderer.destroyRenderTarget(target);
    renderer.destroyRenderTarget(target);
    expect(liveTargetTextures()).toEqual([]);
    expect(() => renderer.render(new Scene3D(), new PerspectiveCamera3D(), target)).toThrow(/destroyed/);

    renderer.createRenderTarget(16, 8);
    renderer.dispose();
    expect(liveTargetTextures()).toEqual([]);
  });

  it('needs a GpuDevice before it makes a target', () => {
    expect(() => new Scene3DRenderer().createRenderTarget(8, 8)).toThrow(/attachGpu/);
  });
});

describe('screenPointOnNodePlane3D', () => {
  function cameraAt(z: number): PerspectiveCamera3D {
    const camera = new PerspectiveCamera3D(90, 1);
    camera.position = [0, 0, z];
    camera.updateCameraMatrices();
    return camera;
  }

  it('returns the local point of a moved and turned plane under a screen point', () => {
    const camera = cameraAt(5);
    const plane = new Node3D();
    plane.position = [1, 0, 0];
    plane.updateMatrixWorld();
    const centre = screenPointOnNodePlane3D(camera, plane, 0, 0)!;
    expect(centre[0]).toBeCloseTo(-1);
    expect(centre[1]).toBeCloseTo(0);
    // With a 90 degree field of view the top of the screen is 5 units up at a distance of 5.
    const top = screenPointOnNodePlane3D(camera, plane, 0, 1)!;
    expect(top[1]).toBeCloseTo(5);
  });

  it('returns null for a plane behind the camera or seen edge-on', () => {
    const plane = new Node3D();
    plane.updateMatrixWorld();
    expect(screenPointOnNodePlane3D(cameraAt(-5), plane, 0, 0)).toBeNull();

    plane.rotation = [0, Math.PI / 2, 0];
    plane.updateMatrixWorld();
    expect(screenPointOnNodePlane3D(cameraAt(5), plane, 0, 0)).toBeNull();
  });
});
