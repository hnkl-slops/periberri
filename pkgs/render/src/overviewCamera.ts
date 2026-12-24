/**
 * A camera for looking around a scene from above, which editors use in place of the camera of the game.
 */

import { PerspectiveCamera3D } from './scene3d.ts';

const START_DISTANCE = 45;
const START_PITCH = -0.95;
const MIN_DISTANCE = 1;
const MAX_DISTANCE = 2000;
/** Stays off the horizon, where a drag across the ground would have no end, and off straight down, where yaw flips. */
const PITCH_RANGE = [-1.55, -0.15] as const;
const ORBIT_PER_PIXEL = 0.005;

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export class OverviewCamera {
  readonly camera = new PerspectiveCamera3D(50);

  /** The point it looks at and turns around. */
  private target: [number, number, number] = [0, 0, 0];
  private distance = START_DISTANCE;
  private yaw = 0;
  private pitch = START_PITCH;

  /** Goes up from where `other` is, facing the same way. */
  riseFrom(other: PerspectiveCamera3D): void {
    const m = other.worldMatrix;
    this.target = [m[12]!, m[13]!, m[14]!];
    this.yaw = Math.atan2(m[8]!, m[10]!);
    this.pitch = START_PITCH;
    this.distance = START_DISTANCE;
    this.place();
  }

  /** Drags the ground along with the pointer, which moved by `dx` and `dy` pixels in a view `viewHeight` pixels high. */
  drag(dx: number, dy: number, viewHeight: number): void {
    const perPixel = (2 * this.distance * Math.tan((this.camera.fovDeg * Math.PI) / 360)) / viewHeight;
    this.move(-dx * perPixel, (dy * perPixel) / Math.sin(-this.pitch));
  }

  /** Moves over the ground by a share of the distance to it, so that a step looks the same from any height. */
  glide(right: number, forward: number): void {
    this.move(right * this.distance, forward * this.distance);
  }

  /** Turns around the point in the middle of the view. */
  orbit(dx: number, dy: number): void {
    this.yaw -= dx * ORBIT_PER_PIXEL;
    this.pitch = clamp(this.pitch - dy * ORBIT_PER_PIXEL, ...PITCH_RANGE);
    this.place();
  }

  /** Multiplies the distance by `factor`. */
  zoom(factor: number): void {
    this.distance = clamp(this.distance * factor, MIN_DISTANCE, MAX_DISTANCE);
    this.place();
  }

  private move(right: number, forward: number): void {
    const [sin, cos] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    this.target[0] += right * cos - forward * sin;
    this.target[2] += -right * sin - forward * cos;
    this.place();
  }

  private place(): void {
    const { camera, target, distance, yaw, pitch } = this;
    const level = Math.cos(pitch) * distance;
    camera.setPosition(target[0] + Math.sin(yaw) * level, target[1] - Math.sin(pitch) * distance, target[2] + Math.cos(yaw) * level);
    camera.setRotationFromEuler(pitch, yaw, 0, 'YXZ');
    camera.near = distance * 0.01;
    camera.far = Math.max(700, distance * 6);
  }
}
