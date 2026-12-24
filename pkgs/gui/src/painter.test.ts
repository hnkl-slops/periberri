import { expect, it } from 'vitest';
import type { GuiPainter } from './painter.ts';

type CanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

it('is a subset of a Canvas 2D context apart from drawImage', () => {
  const fromCanvas = (ctx: Omit<CanvasContext, 'drawImage'>): Omit<GuiPainter, 'drawImage'> => ctx;
  expect(typeof fromCanvas).toBe('function');
});
