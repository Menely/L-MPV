/**
 * Lifecycle phase of the background in-app updater.
 */
export type AppUpdatePhase =
  | "idle"
  | "downloading"
  | "ready"
  | "restarting"
  | "error";

/**
 * Returns true while an update download or staged apply is active.
 */
export function isActiveUpdatePhase(phase: AppUpdatePhase): boolean {
  return (
    phase === "downloading" || phase === "ready" || phase === "restarting"
  );
}

/**
 * Selects the release that should be displayed by the update toast or opened
 * when clicking its changelog button.
 */
export function resolveActiveUpdateRelease(
  phase: AppUpdatePhase,
  targetRelease: UpdateInfo | null,
  fallbackRelease: UpdateInfo | null
): UpdateInfo | null {
  if (isActiveUpdatePhase(phase) || phase === "error") {
    return targetRelease || fallbackRelease;
  }
  return fallbackRelease || targetRelease;
}

/**
 * Update metadata returned from Tauri IPC.
 */
export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_notes: string;
  download_url: string;
  asset_name: string;
  published_at: string;
  release_url?: string;
}

/**
 * Update download progress from a Rust event.
 */
export interface UpdateProgress {
  downloaded: number;
  total: number;
  percentage: number;
}

/**
 * Strips leading v/V prefix from a version string.
 */
export function normalizeVersion(version: string): string {
  return version.replace(/^[vV]/, "");
}

interface ParsedSemver {
  core: number[];
  pre: string[] | null;
}

function parseSemver(version: string): ParsedSemver {
  const withoutBuild = normalizeVersion(version.trim()).split("+")[0] ?? "";
  const dashIndex = withoutBuild.indexOf("-");
  const coreRaw = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild;
  const preRaw = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : "";
  const core = coreRaw.split(".").map((p) => parseInt(p, 10) || 0);
  const pre = preRaw.length > 0 ? preRaw.split(".") : null;
  return { core, pre };
}

function compareNumericId(idA: string, idB: string): number {
  const trimmedA = idA.replace(/^0+/, "");
  const trimmedB = idB.replace(/^0+/, "");
  if (trimmedA.length !== trimmedB.length) {
    return trimmedA.length < trimmedB.length ? -1 : 1;
  }
  if (trimmedA === trimmedB) return 0;
  return trimmedA < trimmedB ? -1 : 1;
}

function comparePrerelease(a: string[] | null, b: string[] | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const idA = a[i];
    const idB = b[i];
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = compareNumericId(idA, idB);
      if (diff !== 0) return diff;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (idA !== idB) {
      return idA < idB ? -1 : 1;
    }
  }
  if (a.length === b.length) return 0;
  return a.length < b.length ? -1 : 1;
}

/**
 * Compares two semver strings (including prerelease tags, ignoring build metadata):
 * returns 1 if v1 > v2, -1 if v1 < v2, 0 if equal.
 */
export function compareVersions(v1: string, v2: string): number {
  const p1 = parseSemver(v1);
  const p2 = parseSemver(v2);
  const max = Math.max(p1.core.length, p2.core.length);
  for (let i = 0; i < max; i++) {
    const a = p1.core[i] || 0;
    const b = p2.core[i] || 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return comparePrerelease(p1.pre, p2.pre);
}

/**
 * Formats byte count into a human-readable string (B / KB / MB / GB).
 */
export function formatBytes(bytes: number, locale: string = "ru"): string {
  if (bytes <= 0) return locale === "en" ? "0 B" : "0 Б";
  const units = locale === "en" ? ["B", "KB", "MB", "GB"] : ["Б", "КБ", "МБ", "ГБ"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}
