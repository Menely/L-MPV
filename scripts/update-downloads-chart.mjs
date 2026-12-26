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
const INFERENCE_TAG = "inference-v1";
const DEPS_TAG = "deps-v1";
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
 * Aggregates release download counts across player versions, AI engines
 * (`inference-v1`), and core native dependencies (`deps-v1`).
 * @param {Array<Record<string, unknown>>} rawReleases
 */
export function summarizeReleases(rawReleases) {
  const skippedTags = [];
  const releases = [];
  let inferenceDownloads = 0;
  let inferencePublishedAt = "";
  let depsDownloads = 0;
  let depsPublishedAt = "";

  for (const rel of rawReleases) {
    if (rel.draft) continue;
    const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
    const lowerTag = tag.toLowerCase();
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

    if (lowerTag === INFERENCE_TAG) {
      inferenceDownloads += allAssetsDownloads;
      if (!inferencePublishedAt) inferencePublishedAt = publishedAt;
      continue;
    }
    if (lowerTag === DEPS_TAG) {
      depsDownloads += allAssetsDownloads;
      if (!depsPublishedAt) depsPublishedAt = publishedAt;
      continue;
    }
    if (!RELEASE_TAG_RE.test(tag)) {
      if (tag) skippedTags.push(tag);
      continue;
    }

    releases.push({
      tag,
      published_at: publishedAt,
      downloads_all_assets: allAssetsDownloads,
      downloads_packages: packageDownloads,
    });
  }

  releases.sort((a, b) => a.published_at.localeCompare(b.published_at));

  const totalPlayer = releases.reduce((sum, r) => sum + r.downloads_all_assets, 0);
  const totalPackages = releases.reduce((sum, r) => sum + r.downloads_packages, 0);
  const totalAllReleases = totalPlayer + inferenceDownloads + depsDownloads;

  return {
    releases,
    skippedTags,
    totalAllAssets: totalPlayer,
    totalPackages,
    totalInference: inferenceDownloads,
    inferencePublishedAt,
    totalDeps: depsDownloads,
    depsPublishedAt,
    totalAllReleases,
  };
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
 * @param {Array<Record<string, unknown>>} existing
 * @param {{
 *   date: string,
 *   total_all_assets: number,
 *   total_packages: number,
 *   total_inference: number,
 *   total_deps: number,
 * }} todayPoint
 */
export function mergeDailySnapshot(existing, todayPoint) {
  const byDate = new Map();
  for (const item of existing) {
    if (item && typeof item.date === "string") {
      byDate.set(item.date, {
        date: item.date,
        total_all_assets: Number(item.total_all_assets) || 0,
        total_packages: Number(item.total_packages) || 0,
        total_inference: Number(item.total_inference) || 0,
        total_deps: Number(item.total_deps) || 0,
      });
    }
  }
  byDate.set(todayPoint.date, todayPoint);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Builds the 3 plotted download series (Player, AI engines, Dependencies).
 * Preserves the historical release timeline before the first daily snapshot
 * (so the chart never collapses to a narrow 2-day span once daily tracking
 * accumulates snapshots) and appends every recorded daily snapshot afterward.
 * @param {{
 *   history: Array<{date: string, total_all_assets: number, total_inference: number, total_deps: number}>,
 *   releases: Array<{tag: string, published_at: string, downloads_all_assets: number}>,
 *   totalInference: number,
 *   inferencePublishedAt: string,
 *   totalDeps: number,
 *   depsPublishedAt: string,
 *   updatedDate: string,
 * }} params
 */
export function buildChartSeries({
  history,
  releases,
  totalInference = 0,
  inferencePublishedAt = "",
  totalDeps = 0,
  depsPublishedAt = "",
  updatedDate = "",
}) {
  const datedHistory = history
    .map((item) => ({ ...item, t: Date.parse(`${item.date}T00:00:00Z`) }))
    .filter((item) => Number.isFinite(item.t))
    .sort((a, b) => a.t - b.t);

  const firstDaily = datedHistory.length > 0 ? datedHistory[0] : null;
  const endT =
    datedHistory.length > 0
      ? datedHistory[datedHistory.length - 1].t
      : Date.parse(`${updatedDate}T00:00:00Z`) || Date.now();

  let running = 0;
  const historicalPlayerPoints = [];
  for (const rel of releases) {
    const t = Date.parse(rel.published_at);
    if (!Number.isFinite(t)) continue;
    if (firstDaily && t >= firstDaily.t) continue;
    running += rel.downloads_all_assets;
    const clamped = firstDaily ? Math.min(running, firstDaily.total_all_assets) : running;
    historicalPlayerPoints.push({ t, value: clamped });
  }

  const playerPoints = [
    ...historicalPlayerPoints,
    ...datedHistory.map((d) => ({ t: d.t, value: d.total_all_assets })),
  ];

  const minT =
    historicalPlayerPoints.length > 0
      ? historicalPlayerPoints[0].t
      : firstDaily
      ? firstDaily.t
      : endT - 86_400_000;

  const buildTagSeries = (publishedAt, dailySelector, fallbackTotal) => {
    const anchorT = firstDaily ? firstDaily.t : endT;
    const rawStart = Date.parse(publishedAt);
    const startT = Number.isFinite(rawStart) ? Math.max(minT, Math.min(rawStart, anchorT)) : minT;
    const points = [];
    if (startT < anchorT) {
      points.push({ t: startT, value: 0 });
    }
    if (datedHistory.length > 0) {
      for (const d of datedHistory) {
        points.push({ t: d.t, value: dailySelector(d) });
      }
    } else {
      if (points.length === 0) {
        points.push({ t: minT, value: 0 });
      }
      points.push({ t: endT, value: fallbackTotal });
    }
    return points;
  };

  const mode =
    datedHistory.length > 0 && historicalPlayerPoints.length > 0
      ? "hybrid"
      : datedHistory.length >= 2
      ? "daily"
      : "release";

  return {
    mode,
    seriesList: [
      { key: "player", label: "Player", points: playerPoints },
      {
        key: "inference",
        label: "AI engines",
        points: buildTagSeries(inferencePublishedAt, (d) => d.total_inference || 0, totalInference),
      },
      {
        key: "deps",
        label: "Dependencies",
        points: buildTagSeries(depsPublishedAt, (d) => d.total_deps || 0, totalDeps),
      },
    ],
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
 * Formats a UTC timestamp as a full month name matching Star History (e.g., `October`).
 * @param {number} ms
 * @param {boolean} showDay
 */
function formatDateLabel(ms, showDay) {
  const date = new Date(ms);
  const opts = showDay
    ? { month: "short", day: "numeric", timeZone: "UTC" }
    : { month: "long", timeZone: "UTC" };
  return date.toLocaleDateString("en-US", opts);
}

/**
 * Renders a minimal, transparent, hand-drawn-style multi-series Download History
 * SVG chart designed to pair seamlessly with Star History on GitHub dark/light themes.
 * @param {{
 *   repo: string,
 *   series: ReturnType<typeof buildChartSeries>,
 *   totals: { player: number, inference: number, deps: number },
 *   isDark: boolean,
 * }} params
 */
export function renderDownloadsChartSvg({ series, totals, isDark }) {
  const width = 800;
  const height = 460;
  const padLeft = 104;
  const padRight = 44;
  const padTop = 74;
  const padBottom = 68;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const palette = isDark
    ? {
        fg: "#e6edf3",
        muted: "#8b949e",
        axis: "#e6edf3",
        legendBg: "#0d1117",
        lines: {
          player: "#34d399",
          inference: "#38bdf8",
          deps: "#fbbf24",
        },
      }
    : {
        fg: "#1f2328",
        muted: "#656d76",
        axis: "#1f2328",
        legendBg: "#ffffff",
        lines: {
          player: "#059669",
          inference: "#0284c7",
          deps: "#d97706",
        },
      };

  const allPoints = series.seriesList.flatMap((s) => s.points);
  const totalAll = totals.player + totals.inference + totals.deps;
  const rawMax = Math.max(totals.player, totals.inference, totals.deps, ...allPoints.map((p) => p.value), 0);
  const { max: yMax, ticks: yTicks } = computeNiceTicks(rawMax);

  const minT = allPoints.length > 0 ? Math.min(...allPoints.map((p) => p.t)) : Date.now() - 86_400_000;
  const maxRawT = allPoints.length > 0 ? Math.max(...allPoints.map((p) => p.t)) : minT + 86_400_000;
  const maxT = maxRawT > minT ? maxRawT : minT + 86_400_000;
  const spanT = maxT - minT;
  const showDay = spanT < 45 * 86_400_000;

  const toX = (t) => padLeft + ((t - minT) / spanT) * plotW;
  const toY = (v) => padTop + plotH - (v / yMax) * plotH;

  const linePathsMarkup = series.seriesList
    .filter((s) => s.points.length > 0)
    .map((s) => {
      const xy = s.points.map((p) => ({ x: toX(p.t), y: toY(p.value) }));
      const color = palette.lines[s.key] || palette.fg;
      const strokeWidth = s.key === "player" ? "3.2" : "2.6";
      return `<path d="${buildSmoothPath(xy)}" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
    })
    .join("\n    ");

  const yTickMarkup = yTicks
    .filter((tick) => tick > 0)
    .map((tick) => {
      const y = toY(tick);
      return `<line x1="${padLeft - 6}" y1="${y.toFixed(1)}" x2="${padLeft}" y2="${y.toFixed(1)}" stroke="${palette.axis}" stroke-width="2" stroke-linecap="round"/>
  <text x="${padLeft - 14}" y="${(y + 5).toFixed(1)}" text-anchor="end" fill="${palette.fg}" font-size="14" font-weight="600">${formatCount(tick)}</text>`;
    })
    .join("\n  ");

  const xTickMarkup = [];
  if (showDay) {
    const xTickCount = Math.min(5, Math.max(2, allPoints.length));
    const seenLabels = new Set();
    for (let i = 0; i < xTickCount; i++) {
      const t = minT + (spanT * i) / (xTickCount - 1);
      const label = formatDateLabel(t, true);
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      const x = toX(t);
      xTickMarkup.push(
        `<line x1="${x.toFixed(1)}" y1="${padTop + plotH}" x2="${x.toFixed(1)}" y2="${padTop + plotH + 6}" stroke="${palette.axis}" stroke-width="2" stroke-linecap="round"/>
  <text x="${x.toFixed(1)}" y="${padTop + plotH + 26}" text-anchor="middle" fill="${palette.fg}" font-size="14" font-weight="600">${escapeXml(label)}</text>`
      );
    }
  } else {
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
        `<line x1="${x.toFixed(1)}" y1="${padTop + plotH}" x2="${x.toFixed(1)}" y2="${padTop + plotH + 6}" stroke="${palette.axis}" stroke-width="2" stroke-linecap="round"/>
  <text x="${x.toFixed(1)}" y="${padTop + plotH + 26}" text-anchor="middle" fill="${palette.fg}" font-size="14" font-weight="600">${escapeXml(formatDateLabel(t, false))}</text>`
      );
    }
  }

  const legendItems = [
    { key: "player", label: `Player · ${formatCount(totals.player)}` },
    { key: "inference", label: `AI engines · ${formatCount(totals.inference)}` },
    { key: "deps", label: `Dependencies · ${formatCount(totals.deps)}` },
  ];
  const maxLegendLen = Math.max(...legendItems.map((item) => item.label.length));
  const legendWidth = Math.max(188, maxLegendLen * 8.6 + 44);
  const legendHeight = 20 + legendItems.length * 24;
  const legendRowsMarkup = legendItems
    .map((item, idx) => {
      const rowY = padTop + 22 + idx * 24;
      const color = palette.lines[item.key];
      return `<rect x="${padLeft + 26}" y="${rowY}" width="11" height="11" rx="2" fill="${color}"/>
  <text x="${padLeft + 44}" y="${rowY + 10}" fill="${palette.fg}" font-size="13.5" font-weight="700">${escapeXml(item.label)}</text>`;
    })
    .join("\n  ");

  const totalBadge = `Total: ${formatCount(totalAll)}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" font-family="'Segoe Print', 'Comic Sans MS', 'Chalkboard SE', 'Bradley Hand', cursive, sans-serif">
  <defs>
    <filter id="sketch" x="-2%" y="-4%" width="104%" height="108%">
      <feTurbulence type="fractalNoise" baseFrequency="0.022" numOctaves="2" seed="7" result="noise"/>
      <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.6" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  </defs>

  <g transform="translate(${width / 2 - 118}, 22)">
    <circle cx="14" cy="14" r="11" stroke="${palette.fg}" stroke-width="2" fill="none" filter="url(#sketch)"/>
    <path d="M 14 8 v 9 M 10 13 l 4 4 l 4 -4" stroke="${palette.fg}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <text x="34" y="21" fill="${palette.fg}" font-size="22" font-weight="700">Download History</text>
  </g>

  <g filter="url(#sketch)">
    ${linePathsMarkup}
    <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="${palette.axis}" stroke-width="2.6" stroke-linecap="round"/>
    <line x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" stroke="${palette.axis}" stroke-width="2.6" stroke-linecap="round"/>
    <rect x="${padLeft + 14}" y="${padTop + 10}" width="${legendWidth.toFixed(0)}" height="${legendHeight}" rx="5" fill="${palette.legendBg}" stroke="${palette.axis}" stroke-width="2"/>
  </g>

  ${yTickMarkup}
  ${xTickMarkup.join("\n  ")}

  ${legendRowsMarkup}

  <text x="26" y="${padTop + plotH / 2}" text-anchor="middle" transform="rotate(-90 26 ${padTop + plotH / 2})" fill="${palette.fg}" font-size="15" font-weight="700">GitHub Downloads</text>
  <text x="${padLeft + plotW / 2}" y="${height - 16}" text-anchor="middle" fill="${palette.fg}" font-size="15" font-weight="700">Date</text>
  <text x="${width - padRight}" y="${height - 16}" text-anchor="end" fill="${palette.muted}" font-size="12.5" font-weight="600">${escapeXml(totalBadge)}</text>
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
  let totalInference;
  let inferencePublishedAt;
  let totalDeps;
  let depsPublishedAt;

  if (fromCache) {
    releases = Array.isArray(prev.releases) ? prev.releases : [];
    history = prev.history;
    totalAllAssets = Number(prev.total_all_assets) || 0;
    totalPackages = Number(prev.total_packages) || 0;
    totalInference = Number(prev.total_inference) || 0;
    inferencePublishedAt =
      typeof prev.inference_published_at === "string" ? prev.inference_published_at : "";
    totalDeps = Number(prev.total_deps) || 0;
    depsPublishedAt =
      typeof prev.deps_published_at === "string" ? prev.deps_published_at : "";
    today =
      typeof prev.updated_at === "string" && prev.updated_at
        ? prev.updated_at
        : new Date().toISOString().slice(0, 10);
  } else {
    const rawReleases = await fetchAllReleases(repo, token);
    const summary = summarizeReleases(rawReleases);
    releases = summary.releases;
    totalAllAssets = summary.totalAllAssets;
    totalPackages = summary.totalPackages;
    totalInference = summary.totalInference;
    inferencePublishedAt = summary.inferencePublishedAt;
    totalDeps = summary.totalDeps;
    depsPublishedAt = summary.depsPublishedAt;

    if (summary.skippedTags.length > 0) {
      console.log(`Skipped non-version tags: ${summary.skippedTags.join(", ")}`);
    }

    today = new Date().toISOString().slice(0, 10);
    history = mergeDailySnapshot(prev.history, {
      date: today,
      total_all_assets: totalAllAssets,
      total_packages: totalPackages,
      total_inference: totalInference,
      total_deps: totalDeps,
    });
  }

  const totalAllReleases = totalAllAssets + totalInference + totalDeps;
  const payload = {
    repository: repo,
    updated_at: today,
    total_all_releases: totalAllReleases,
    total_all_assets: totalAllAssets,
    total_packages: totalPackages,
    total_inference: totalInference,
    inference_published_at: inferencePublishedAt,
    total_deps: totalDeps,
    deps_published_at: depsPublishedAt,
    history,
    releases,
  };

  const series = buildChartSeries({
    history,
    releases,
    totalInference,
    inferencePublishedAt,
    totalDeps,
    depsPublishedAt,
    updatedDate: today,
  });
  const totals = {
    player: totalAllAssets,
    inference: totalInference,
    deps: totalDeps,
  };

  fs.writeFileSync(historyPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    path.join(outputDir, DARK_SVG_FILE),
    renderDownloadsChartSvg({ repo, series, totals, isDark: true }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(outputDir, LIGHT_SVG_FILE),
    renderDownloadsChartSvg({ repo, series, totals, isDark: false }),
    "utf8"
  );

  console.log(
    `Updated ${OUTPUT_DIR}: releases=${releases.length}, historyPoints=${history.length}, mode=${series.mode}, player=${totalAllAssets}, inference=${totalInference}, deps=${totalDeps}, total=${totalAllReleases}`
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
