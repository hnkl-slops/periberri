const MIN_GROWTH_MS = 1;

/** Whether a part of a frame took so much longer than usual that it is worth a look. */
export function isSlowerThanUsual(milliseconds: number, usual: number): boolean {
  return milliseconds - usual > MIN_GROWTH_MS && milliseconds > usual * 2;
}
