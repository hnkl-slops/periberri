import { describe, expect, it } from 'vitest';
import { OverviewCamera } from './overviewCamera.ts';
import { PerspectiveCamera3D } from './scene3d.ts';

const SIZE = 600;

/** Where a point of the world is in a square view of `SIZE` pixels. */
function project({ camera }: OverviewCamera, [x, y, z]: readonly [number, number, number]): [number, number] {
  camera.aspect = 1;
  const m = camera.updateCameraMatrices().viewProjMatrix;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  return [
    ((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w + 1) * (SIZE / 2),
    (1 - (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w) * (SIZE / 2),
  ];
}

function openOverview(): OverviewCamera {
  const player = new PerspectiveCamera3D();
  player.setPosition(10, 2, -4);
  player.setRotationFromEuler(0.3, 0.7, 0, 'YXZ');
  player.updateCameraMatrices();
  const overview = new OverviewCamera();
  overview.riseFrom(player);
  return overview;
}

describe('OverviewCamera', () => {
  it('looks down at the camera it rises from, facing the same way', () => {
    const overview = openOverview();
    const [x, y] = project(overview, [10, 2, -4]);
    expect(x).toBeCloseTo(SIZE / 2, 2);
    expect(y).toBeCloseTo(SIZE / 2, 2);
    expect(overview.camera.position[1]).toBeGreaterThan(30);
    // A step along the player's view goes up in the picture.
    const ahead = project(overview, [10 - Math.sin(0.7), 2, -4 - Math.cos(0.7)]);
    expect(ahead[0]).toBeCloseTo(SIZE / 2, 2);
    expect(ahead[1]).toBeLessThan(SIZE / 2);
  });

  it('keeps the ground under the pointer when dragged', () => {
    const overview = openOverview();
    overview.drag(5, 3, SIZE);
    const [x, y] = project(overview, [10, 2, -4]);
    expect(x).toBeCloseTo(SIZE / 2 + 5, 0);
    expect(y).toBeCloseTo(SIZE / 2 + 3, 0);
  });

  it('turns and zooms around the middle of the view', () => {
    const overview = openOverview();
    overview.orbit(120, 5000);
    overview.zoom(0.25);
    const [x, y] = project(overview, [10, 2, -4]);
    expect(x).toBeCloseTo(SIZE / 2, 2);
    expect(y).toBeCloseTo(SIZE / 2, 2);
    expect(overview.camera.position[1]).toBeGreaterThan(2);
  });
});
