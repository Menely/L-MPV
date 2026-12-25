import test from "node:test";
import assert from "node:assert/strict";
import {
  buildChartSeries,
  escapeXml,
  mergeDailySnapshot,
  renderDownloadsChartSvg,
  summarizeReleases,
} from "./update-downloads-chart.mjs";

test("summarizeReleases excludes drafts and non-version helper tags", () => {
  const result = summarizeReleases([
    {
      tag_name: "deps-v1",
      draft: false,
      published_at: "2026-09-01T00:00:00Z",
      assets: [{ name: "mpv_libs.zip", download_count: 500 }],
    },
    {
      tag_name: "v2.8.4",
      draft: true,
      published_at: "2026-12-16T00:00:00Z",
      assets: [{ name: "L-MPV-v2.8.4-portable.zip", download_count: 99 }],
    },
    {
      tag_name: "v2.8.5",
      draft: false,
      published_at: "2026-12-19T00:00:00Z",
      assets: [
        { name: "L-MPV-v2.8.5-portable.zip", download_count: 120 },
        { name: "L-MPV_2.8.5_x64-setup.exe", download_count: 80 },
        { name: "l-mpv.exe", download_count: 45 },
        { name: "checksums.json", download_count: 45 },
      ],
    },
    {
      tag_name: "v2.8.0",
      draft: false,
      published_at: "2026-11-01T00:00:00Z",
      assets: [{ name: "L-MPV-v2.8.0-portable.zip", download_count: 300 }],
    },
  ]);

  assert.deepEqual(result.skippedTags, ["deps-v1"]);
  assert.deepEqual(
    result.releases.map((r) => r.tag),
    ["v2.8.0", "v2.8.5"]
  );
  assert.equal(result.totalAllAssets, 590);
  assert.equal(result.totalPackages, 500);
});

test("mergeDailySnapshot is idempotent per date and sorted chronologically", () => {
  const merged = mergeDailySnapshot(
    [
      { date: "2026-12-26", total_all_assets: 100, total_packages: 80 },
      { date: "2026-12-24", total_all_assets: 50, total_packages: 40 },
    ],
    { date: "2026-12-26", total_all_assets: 120, total_packages: 95 }
  );

  assert.deepEqual(merged, [
    { date: "2026-12-24", total_all_assets: 50, total_packages: 40 },
    { date: "2026-12-26", total_all_assets: 120, total_packages: 95 },
  ]);
});

test("buildChartSeries falls back to cumulative releases until 2 daily snapshots exist", () => {
  const releases = [
    { tag: "v2.0.0", published_at: "2026-09-10T00:00:00Z", downloads_all_assets: 100, downloads_packages: 100 },
    { tag: "v2.5.0", published_at: "2026-10-10T00:00:00Z", downloads_all_assets: 250, downloads_packages: 200 },
  ];

  const releaseMode = buildChartSeries(
    [{ date: "2026-12-26", total_all_assets: 350, total_packages: 300 }],
    releases
  );
  assert.equal(releaseMode.mode, "release");
  assert.deepEqual(
    releaseMode.points.map((p) => p.value),
    [100, 350]
  );

  const dailyMode = buildChartSeries(
    [
      { date: "2026-12-25", total_all_assets: 330, total_packages: 285 },
      { date: "2026-12-26", total_all_assets: 350, total_packages: 300 },
    ],
    releases
  );
  assert.equal(dailyMode.mode, "daily");
  assert.deepEqual(
    dailyMode.points.map((p) => p.value),
    [330, 350]
  );
});

test("escapeXml escapes all XML special characters", () => {
  assert.equal(escapeXml(`<a&b "c" 'd'>`), "&lt;a&amp;b &quot;c&quot; &apos;d&apos;&gt;");
});

test("renderDownloadsChartSvg uses SVG 1.1 stop-color/stop-opacity instead of rgba()", () => {
  const series = buildChartSeries(
    [
      { date: "2026-10-01", total_all_assets: 100, total_packages: 80 },
      { date: "2026-12-25", total_all_assets: 450, total_packages: 310 },
    ],
    []
  );
  for (const isDark of [true, false]) {
    const svg = renderDownloadsChartSvg({
      repo: "Menely/L-MPV",
      series,
      totalAllAssets: 450,
      totalPackages: 310,
      updatedDate: "2026-12-25",
      isDark,
    });
    assert.ok(!svg.includes("rgba("), "SVG must avoid rgba() for SVG 1.1 compatibility");
    assert.ok(svg.includes("stop-opacity="), "SVG gradient should specify stop-opacity");
    assert.ok(svg.includes("Oct 2026") || svg.includes("Nov 2026") || svg.includes("Dec 2026"));
  }
});
