import type { TitleBarMode } from '@periberri/builder';
import { useId } from 'react';

const WIDTH = 240;
const HEIGHT = 68;
const BAR = 18;
/** Left edge of the window. Its right edge is as far in, and its lower part is cut off. */
const LEFT = 12;
const TOP = 10;
const INNER = WIDTH - LEFT * 2;

/** Draws the top of the window of a game, to show where its title bar goes. */
export function TitleBarPicture({ mode }: { mode: TitleBarMode }) {
  const id = useId();
  const isReserved = mode === 'reserved';
  const top = isReserved ? BAR : 0;
  const ink = '#1a202c';
  const middle = BAR / 2;
  const outline = `M0 ${HEIGHT} V6 a6 6 0 0 1 6 -6 H${INNER - 6} a6 6 0 0 1 6 6 V${HEIGHT}`;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="block w-full rounded-md bg-studio-subtle">
      <defs>
        <clipPath id={`${id}-window`}>
          <path d={`${outline} Z`} />
        </clipPath>
        <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g transform={`translate(${LEFT} ${TOP})`}>
        <g clipPath={`url(#${id}-window)`}>
          <rect width={INNER} height={HEIGHT} fill="#8fc3f0" />
          <rect x="22" y={top + 7} width="44" height={HEIGHT} fill="#1f4f86" />
          <rect x="84" y={top + 24} width="34" height={HEIGHT} fill="#2f6aa8" />
          <rect x="140" y={top + 4} width="50" height={HEIGHT} fill="#1f4f86" />
          {isReserved ? (
            <rect width={INNER} height={BAR} fill="#6fa3d6" />
          ) : (
            <rect width={INNER} height={BAR * 2} fill={`url(#${id}-fade)`} />
          )}
          <rect x={INNER / 2 - 28} y={middle - 3.5} width="7" height="7" rx="1.5" fill="#e0592a" />
          <rect x={INNER / 2 - 16} y={middle - 1.75} width="44" height="3.5" rx="1.75" fill={ink} />
          <g transform={`translate(${INNER - 60} ${middle})`} stroke={ink} strokeWidth="0.9" fill="none">
            <path d="M7 0 h6" />
            <rect x="27" y="-3" width="6" height="6" />
            <path d="M47 -3 l6 6 M53 -3 l-6 6" />
          </g>
        </g>
        <path d={outline} fill="none" className="stroke-studio-border-strong" />
      </g>
    </svg>
  );
}
