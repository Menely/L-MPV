#!/usr/bin/env node
/**
 * Fetches GitHub Releases download counts for the repository, appends a daily
 * snapshot to `assets/stats/downloads-history.json`, and renders matching dark
 * and light SVG charts (`downloads-history-{dark,light}.svg`).
 *
 * Uses only Node.js built-ins (Node 20+).
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_REPO = "Menely/L-MPV";
const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+/i;
const OUTPUT_DIR = path.join("assets", "stats");
const HISTORY_FILE = "downloads-history.json";
const DARK_SVG_FILE = "downloads-history-dark.svg";
const LIGHT_SVG_FILE = "downloads-history-light.svg";

/**
 * Escapes text for safe embedding inside SVG XML nodes.
 * @param {string} value
 * @returns {string}
 */
export function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Parses the `rel="next"` URL from a GitHub HTTP `Link` header.
 * @param {string | null} linkHeader
 * @returns {string | null}
 */
function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/i);
    if (match) return match[1];
  }
  return null;
}

/**
 * Fetches all releases from the GitHub REST API with full pagination.
 * @param {string} repo
 * @param {string | undefined} token
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function fetchAllReleases(repo, token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "L-MPV-Downloads-Chart",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const releases = [];
  let url = `https://api.github.com/repos/${repo}/releases?per_page=100`;

  while (url) {
    const resp = await fetch(url, { headers });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      throw new Error(
        `GitHub API request failed (${resp.status} ${resp.statusText}) for ${url}: ${body.slice(0, 300)}`
      );
    }
    const page = await resp.json();
    if (!Array.isArray(page)) {
      throw new Error(`Unexpected GitHub API payload (expected array) from ${url}`);
    }
    releases.push(...page);
    url = parseNextLink(resp.headers.get("link"));
  }

  return releases;
}

/**
 * Returns true when an asset name represents a primary downloadable package
 * (portable archive or installer) rather than a metadata file or helper DLL.
 * @param {string} name
 * @returns {boolean}
 */
function isPackageAsset(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".zip") || lower.endsWith(".msi")) return true;
  return (
    lower.endsWith(".exe") &&
    (lower.includes("setup") || lower.includes("installer") || lower.includes("portable"))
  );
}

/**
 * Aggregates player release download counts (excluding non-version helper tags
 * such as `deps-v1` and `inference-v1`).
 * @param {Array<Record<string, unknown>>} rawReleases
 */
export function summarizeReleases(rawReleases) {
  const skippedTags = [];
  const releases = [];

  for (const rel of rawReleases) {
    if (rel.draft) continue;
    const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
    if (!RELEASE_TAG_RE.test(tag)) {
      if (tag) skippedTags.push(tag);
      continue;
    }

    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    let allAssetsDownloads = 0;
    let packageDownloads = 0;

    for (const asset of assets) {
      const count =
        typeof asset?.download_count === "number" && Number.isFinite(asset.download_count)
          ? Math.max(0, Math.trunc(asset.download_count))
          : 0;
      const name = typeof asset?.name === "string" ? asset.name : "";
      allAssetsDownloads += count;
      if (isPackageAsset(name)) {
        packageDownloads += count;
      }
    }

    const publishedAt =
      typeof rel.published_at === "string" && rel.published_at
        ? rel.published_at
        : typeof rel.created_at === "string"
        ? rel.created_at
        : "";

    releases.push({
      tag,
      published_at: publishedAt,
      downloads_all_assets: allAssetsDownloads,
      downloads_packages: packageDownloads,
    });
  }

  releases.sort((a, b) => a.published_at.localeCompare(b.published_at));

  const totalAllAssets = releases.reduce((sum, r) => sum + r.downloads_all_assets, 0);
  const totalPackages = releases.reduce((sum, r) => sum + r.downloads_packages, 0);

  return { releases, skippedTags, totalAllAssets, totalPackages };
}

/**
 * Loads existing history JSON if present; returns an empty structure otherwise.
 * @param {string} historyPath
 */
function loadHistory(historyPath) {
  if (!fs.existsSync(historyPath)) {
    return { history: [], releases: [], updated_at: "" };
  }
  const raw = fs.readFileSync(historyPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.history)) {
    throw new Error(`Invalid history file format in ${historyPath}`);
  }
  return parsed;
}

/**
 * Merges today's UTC snapshot into the sorted history array (idempotent per day).
 * @param {Array<{date: string, total_all_assets: number, total_packages: number}>} existing
 * @param {{date: string, total_all_assets: number, total_packages: number}} todayPoint
 */
export function mergeDailySnapshot(existing, todayPoint) {
  const byDate = new Map();
  for (const item of existing) {
    if (item && typeof item.date === "string") {
      byDate.set(item.date, {
        date: item.date,
        total_all_assets: Number(item.total_all_assets) || 0,
        total_packages: Number(item.total_packages) || 0,
      });
    }
  }
  byDate.set(todayPoint.date, todayPoint);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Builds the series to plot: exact daily snapshots once at least 2 daily points
 * exist, or cumulative downloads across historical releases from day 1.
 * @param {Array<{date: string, total_all_assets: number, total_packages: number}>} history
 * @param {Array<{tag: string, published_at: string, downloads_all_assets: number, downloads_packages: number}>} releases
 */
export function buildChartSeries(history, releases) {
  const useDaily = history.length >= 2;
  if (useDaily) {
    const points = history.map((item) => ({
      t: Date.parse(`${item.date}T00:00:00Z`),
      value: item.total_all_assets,
      label: item.date,
    }));
    return {
      mode: "daily",
      subtitle: "Cumulative daily snapshots · all release assets",
      points: points.filter((p) => Number.isFinite(p.t)),
    };
  }

  let running = 0;
  const points = [];
  for (const rel of releases) {
    const t = Date.parse(rel.published_at);
    if (!Number.isFinite(t)) continue;
    running += rel.downloads_all_assets;
    points.push({
      t,
      value: running,
      label: rel.tag,
    });
  }

  return {
    mode: "release",
    subtitle: "Cumulative by release publish date · daily tracking active",
    points,
  };
}

/**
 * Computes clean axis tick values from 0 up to a rounded ceiling.
 * @param {number} maxValue
 */
function computeNiceTicks(maxValue) {
  if (maxValue <= 0) return { max: 10, ticks: [0, 5, 10] };
  const targetSteps = 4;
  const roughStep = maxValue / targetSteps;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;

  let stepFactor = 10;
  if (normalized <= 1) stepFactor = 1;
  else if (normalized <= 2) stepFactor = 2;
  else if (normalized <= 5) stepFactor = 5;

  const step = stepFactor * magnitude;
  const max = Math.ceil(maxValue / step) * step;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) {
    ticks.push(Math.round(v));
  }
  return { max, ticks };
}

/**
 * Generates a smooth monotone cubic SVG path through ordered (x, y) points.
 * Prevents overshoot between flat and steep segments.
 * @param {Array<{x: number, y: number}>} pts
 */
function buildSmoothPath(pts) {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  const dx = [];
  const dy = [];
  const slopes = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dxi = Math.max(pts[i + 1].x - pts[i].x, 0.001);
    const dyi = pts[i + 1].y - pts[i].y;
    dx.push(dxi);
    dy.push(dyi);
    slopes.push(dyi / dxi);
  }

  const tangents = new Array(pts.length).fill(0);
  tangents[0] = slopes[0];
  tangents[pts.length - 1] = slopes[slopes.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  for (let i = 0; i < slopes.length; i++) {
    if (Math.abs(slopes[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slopes[i];
      const b = tangents[i + 1] / slopes[i];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        tangents[i] = tau * a * slopes[i];
        tangents[i + 1] = tau * b * slopes[i];
      }
    }
  }

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const step = dx[i] / 3;
    const cp1x = pts[i].x + step;
    const cp1y = pts[i].y + tangents[i] * step;
    const cp2x = pts[i + 1].x - step;
    const cp2y = pts[i + 1].y - tangents[i + 1] * step;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

/**
 * Formats integer counts compactly (e.g., `2,140`).
 * @param {number} n
 */
function formatCount(n) {
  return Math.round(n).toLocaleString("en-US");
}

/**
 * Formats a UTC timestamp as a concise month label (e.g., `Oct 2026`).
 * @param {number} ms
 * @param {boolean} showDay
 */
function formatDateLabel(ms, showDay) {
  const date = new Date(ms);
  const opts = showDay
    ? { month: "short", day: "numeric", timeZone: "UTC" }
    : { month: "short", year: "numeric", timeZone: "UTC" };
  return date.toLocaleDateString("en-US", opts);
}

/**
 * Renders the download history SVG chart for dark or light GitHub theme.
 * @param {{
 *   repo: string,
 *   series: ReturnType<typeof buildChartSeries>,
 *   totalAllAssets: number,
 *   totalPackages: number,
 *   updatedDate: string,
 *   isDark: boolean,
 * }} params
 */
export function renderDownloadsChartSvg({
  repo,
  series,
  totalAllAssets,
  totalPackages,
  updatedDate,
  isDark,
}) {
  const width = 800;
  const height = 420;
  const padLeft = 78;
  const padRight = 36;
  const padTop = 76;
  const padBottom = 68;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const palette = isDark
    ? {
        bg: "#0d1117",
        border: "#30363d",
        fg: "#e6edf3",
        muted: "#8b949e",
        grid: "#21262d",
        axis: "#8b949e",
        line: "#34d399",
        areaColor: "#34d399",
        areaTopOpacity: "0.24",
        areaBottomOpacity: "0.01",
        legendBg: "#161b22",
      }
    : {
        bg: "#ffffff",
        border: "#d0d7de",
        fg: "#1f2328",
        muted: "#57606a",
        grid: "#eaeef2",
        axis: "#57606a",
        line: "#059669",
        areaColor: "#059669",
        areaTopOpacity: "0.18",
        areaBottomOpacity: "0.01",
        legendBg: "#f6f8fa",
      };

  const points = series.points;
  const rawMax = Math.max(totalAllAssets, ...points.map((p) => p.value), 0);
  const { max: yMax, ticks: yTicks } = computeNiceTicks(rawMax);

  const minT = points.length > 0 ? points[0].t : Date.now() - 86_400_000;
  const maxT =
    points.length > 1 && points[points.length - 1].t > minT
      ? points[points.length - 1].t
      : minT + 86_400_000;
  const spanT = maxT - minT;
  const showDay = spanT < 45 * 86_400_000;

  const toX = (t) => padLeft + ((t - minT) / spanT) * plotW;
  const toY = (v) => padTop + plotH - (v / yMax) * plotH;

  const xyPoints =
    points.length > 0
      ? points.map((p) => ({ x: toX(p.t), y: toY(p.value), label: p.label, value: p.value }))
      : [{ x: padLeft, y: padTop + plotH, label: "", value: 0 }];

  const linePath = buildSmoothPath(xyPoints);
  const firstPt = xyPoints[0];
  const lastPt = xyPoints[xyPoints.length - 1];
  const areaPath = `${linePath} L ${lastPt.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${firstPt.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

  const yTickMarkup = yTicks
    .map((tick) => {
      const y = toY(tick);
      const gridLine =
        tick === 0
          ? ""
          : `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1"/>`;
      return `${gridLine}
  <line x1="${padLeft - 5}" y1="${y.toFixed(1)}" x2="${padLeft}" y2="${y.toFixed(1)}" stroke="${palette.axis}" stroke-width="1.2"/>
  <text x="${padLeft - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${palette.muted}" font-size="12">${formatCount(tick)}</text>`;
    })
    .join("\n  ");

  const xTickMarkup = [];
  if (showDay) {
    const xTickCount = Math.min(5, Math.max(2, xyPoints.length));
    const seenLabels = new Set();
    for (let i = 0; i < xTickCount; i++) {
      const t = minT + (spanT * i) / (xTickCount - 1);
      const label = formatDateLabel(t, true);
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      const x = toX(t);
      xTickMarkup.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop + plotH}" x2="${x.toFixed(1)}" y2="${padTop + plotH + 5}" stroke="${palette.axis}" stroke-width="1.2"/>
  <text x="${x.toFixed(1)}" y="${padTop + plotH + 22}" text-anchor="middle" fill="${palette.muted}" font-size="12">${escapeXml(label)}</text>`
      );
    }
  } else {
    // Place ticks cleanly at the start of each UTC month (no duplicate "Sep 2026" labels).
    const cursor = new Date(minT);
    cursor.setUTCDate(1);
    cursor.setUTCHours(0, 0, 0, 0);
    if (cursor.getTime() < minT) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const monthTicks = [];
    while (cursor.getTime() <= maxT) {
      monthTicks.push(cursor.getTime());
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    const step = Math.max(1, Math.ceil(monthTicks.length / 6));
    for (let i = 0; i < monthTicks.length; i += step) {
      const t = monthTicks[i];
      const x = toX(t);
      xTickMarkup.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop + plotH}" x2="${x.toFixed(1)}" y2="${padTop + plotH + 5}" stroke="${palette.axis}" stroke-width="1.2"/>
  <text x="${x.toFixed(1)}" y="${padTop + plotH + 22}" text-anchor="middle" fill="${palette.muted}" font-size="12">${escapeXml(formatDateLabel(t, false))}</text>`
      );
    }
  }

  const dotsMarkup = xyPoints
    .map((pt) => {
      const tip = pt.label ? `${pt.label}: ${formatCount(pt.value)} downloads` : `${formatCount(pt.value)}`;
      return `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.6" fill="${palette.line}" stroke="${palette.bg}" stroke-width="1.2"><title>${escapeXml(tip)}</title></circle>`;
    })
    .join("\n  ");

  const legendText = `${repo.toLowerCase()} · ${formatCount(totalAllAssets)}`;
  const legendWidth = Math.max(190, legendText.length * 7.6 + 34);
  const packagesNote =
    totalPackages > 0 && totalPackages !== totalAllAssets
      ? `Packages: ${formatCount(totalPackages)} · `
      : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif">
  <defs>
    <linearGradient id="dl-area" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${palette.areaColor}" stop-opacity="${palette.areaTopOpacity}"/>
      <stop offset="100%" stop-color="${palette.areaColor}" stop-opacity="${palette.areaBottomOpacity}"/>
    </linearGradient>
  </defs>

  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="10" fill="${palette.bg}" stroke="${palette.border}" stroke-width="1.2"/>

  <text x="${width / 2}" y="38" text-anchor="middle" fill="${palette.fg}" font-size="21" font-weight="700">Download History</text>
  <text x="${width / 2}" y="58" text-anchor="middle" fill="${palette.muted}" font-size="12">${escapeXml(series.subtitle)}</text>

  ${yTickMarkup}
  ${xTickMarkup.join("\n  ")}

  <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="${palette.axis}" stroke-width="1.5"/>
  <line x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" stroke="${palette.axis}" stroke-width="1.5"/>

  <path d="${areaPath}" fill="url(#dl-area)"/>
  <path d="${linePath}" stroke="${palette.line}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  ${dotsMarkup}

  <rect x="${padLeft + 14}" y="${padTop + 12}" width="${legendWidth.toFixed(0)}" height="30" rx="6" fill="${palette.legendBg}" stroke="${palette.border}" stroke-width="1"/>
  <rect x="${padLeft + 26}" y="${padTop + 22}" width="10" height="10" rx="2" fill="${palette.line}"/>
  <text x="${padLeft + 44}" y="${padTop + 31}" fill="${palette.fg}" font-size="12.5" font-weight="600">${escapeXml(legendText)}</text>

  <text x="20" y="${padTop + plotH / 2}" text-anchor="middle" transform="rotate(-90 20 ${padTop + plotH / 2})" fill="${palette.fg}" font-size="12.5" font-weight="600">GitHub Downloads</text>
  <text x="${padLeft + plotW / 2}" y="${height - 16}" text-anchor="middle" fill="${palette.muted}" font-size="12">${escapeXml(series.mode === "daily" ? "Date" : "Release Date")}</text>
  <text x="${width - padRight}" y="${height - 16}" text-anchor="end" fill="${palette.muted}" font-size="11">${escapeXml(`${packagesNote}Updated ${updatedDate}`)}</text>
</svg>
`;
}

/**
 * Main CLI entrypoint.
 */
async function main() {
  const fromCache = process.argv.includes("--from-cache");
  const repo = (process.env.GITHUB_REPOSITORY || DEFAULT_REPO).trim();
  const token = process.env.GITHUB_TOKEN?.trim() || undefined;
  const outputDir = path.resolve(process.cwd(), OUTPUT_DIR);
  const historyPath = path.join(outputDir, HISTORY_FILE);

  fs.mkdirSync(outputDir, { recursive: true });

  const prev = loadHistory(historyPath);
  let today;
  let history;
  let releases;
  let totalAllAssets;
  let totalPackages;

  if (fromCache) {
    releases = Array.isArray(prev.releases) ? prev.releases : [];
    history = prev.history;
    totalAllAssets = Number(prev.total_all_assets) || 0;
    totalPackages = Number(prev.total_packages) || 0;
    today = typeof prev.updated_at === "string" && prev.updated_at ? prev.updated_at : new Date().toISOString().slice(0, 10);
  } else {
    const rawReleases = await fetchAllReleases(repo, token);
    const summary = summarizeReleases(rawReleases);
    releases = summary.releases;
    totalAllAssets = summary.totalAllAssets;
    totalPackages = summary.totalPackages;

    if (summary.skippedTags.length > 0) {
      console.log(`Skipped non-version tags: ${summary.skippedTags.join(", ")}`);
    }

    today = new Date().toISOString().slice(0, 10);
    history = mergeDailySnapshot(prev.history, {
      date: today,
      total_all_assets: totalAllAssets,
      total_packages: totalPackages,
    });
  }

  const payload = {
    repository: repo,
    updated_at: today,
    total_all_assets: totalAllAssets,
    total_packages: totalPackages,
    history,
    releases,
  };

  const series = buildChartSeries(history, releases);

  fs.writeFileSync(historyPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(outputDir, DARK_SVG_FILE),
    renderDownloadsChartSvg({
      repo,
      series,
      totalAllAssets,
      totalPackages,
      updatedDate: today,
      isDark: true,
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(outputDir, LIGHT_SVG_FILE),
    renderDownloadsChartSvg({
      repo,
      series,
      totalAllAssets,
      totalPackages,
      updatedDate: today,
      isDark: false,
    }),
    "utf8"
  );

  console.log(
    `Updated ${OUTPUT_DIR}: releases=${releases.length}, historyPoints=${history.length}, mode=${series.mode}, totalAllAssets=${totalAllAssets}, totalPackages=${totalPackages}`
  );
}

const isEntrypoint =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  main().catch((err) => {
    console.error("Failed to update downloads chart:", err);
    process.exit(1);
  });
}
