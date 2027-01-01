/** Background videos are decoration: skip them for anyone who asked for less data or less motion. */
export function wantsVideo() {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !conn?.saveData && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
