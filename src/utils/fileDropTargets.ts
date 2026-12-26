interface Point { x: number; y: number }
interface Target { element: () => HTMLElement | null; hover: (active: boolean) => void; drop: (paths: string[]) => void | Promise<void> }
const targets = new Set<Target>();
export function registerFileDropTarget(target: Target): () => void {
  targets.add(target); return () => { targets.delete(target); };
}
function targetAt(point: Point): Target | undefined {
  const ratio = window.devicePixelRatio || 1;
  const x = point.x / ratio, y = point.y / ratio;
  return [...targets].reverse().find(target => {
    const bounds = target.element()?.getBoundingClientRect();
    return bounds && bounds.width > 0 && bounds.height > 0 && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
  });
}
export function updateFileDropTarget(point?: Point): void {
  const active = point ? targetAt(point) : undefined;
  for (const target of targets) target.hover(target === active);
}
const internalDrops = new Map<string, number>();
function normalizeDropPath(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}
function releaseInternalDropPaths(paths: string[]): void {
  for (const path of paths) {
    const key = normalizeDropPath(path);
    const next = (internalDrops.get(key) ?? 0) - 1;
    if (next <= 0) internalDrops.delete(key);
    else internalDrops.set(key, next);
  }
}
/** Remember paths dragged out of the gallery so their drop back into our webview is ignored. */
export function beginInternalFileDrop(paths: string[]): void {
  for (const path of paths) {
    const key = normalizeDropPath(path);
    internalDrops.set(key, (internalDrops.get(key) ?? 0) + 1);
  }
}
/** Releases internal drag suppression, optionally after a short grace window for async WebView drop delivery. */
export function endInternalFileDrop(paths: string[], delayMs = 0): void {
  if (delayMs > 0) {
    const snapshot = [...paths];
    window.setTimeout(() => releaseInternalDropPaths(snapshot), delayMs);
    return;
  }
  releaseInternalDropPaths(paths);
}
export function isInternalFileDrop(paths: string[]): boolean {
  return paths.length > 0 && paths.every(path => (internalDrops.get(normalizeDropPath(path)) ?? 0) > 0);
}
/** Claim before the global player's handler opens the first dropped file. */
export function dispatchFileDrop(paths: string[], point: Point): boolean {
  const target = targetAt(point);
  if (!target) return false;
  void Promise.resolve().then(() => target.drop([...paths])).catch(error => console.error("Playlist drop:", error));
  return true;
}
