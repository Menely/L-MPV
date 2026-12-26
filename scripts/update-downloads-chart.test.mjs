import test from "node:test";
import assert from "node:assert/strict";
import {
  buildChartSeries,
  escapeXml,
  mergeDailySnapshot,
  renderDownloadsChartSvg,
  summarizeReleases,
} from "./update-downloads-chart.mjs";

test("summarizeReleases separates player, inference-v1, deps-v1, and skips drafts/other tags", () => {
  const result = summarizeReleases([
    {
      tag_name: "deps-v1",
      draft: false,
      published_at: "2026-09-01T00:00:00Z",
      assets: [{ name: "mpv_libs.zip", download_count: 120 }],
    },
    {
      tag_name: "inference-v1",
      draft: false,
      published_at: "2026-10-01T00:00:00Z",
      assets: [{ name: "aji-windows-x64.zip", download_count: 240 }],
    },
    {
      tag_name: "misc-tag",
      draft: false,
      published_at: "2026-10-05T00:00:00Z",
      assets: [{ name: "notes.txt", download_count: 10 }],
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

  assert.deepEqual(result.skippedTags, ["misc-tag"]);
  assert.deepEqual(
    result.releases.map((r) => r.tag),
    ["v2.8.0", "v2.8.5"]
  );
  assert.equal(result.totalAllAssets, 590);
  assert.equal(result.totalPackages, 500);
  assert.equal(result.totalInference, 240);
  assert.equal(result.totalDeps, 120);
  assert.equal(result.totalAllReleases, 950);
});

test("mergeDailySnapshot is idempotent per date and sorted chronologically", () => {
  const merged = mergeDailySnapshot(
    [
      { date: "2026-12-26", total_all_assets: 100, total_packages: 80, total_inference: 20, total_deps: 10 },
      { date: "2026-12-24", total_all_assets: 50, total_packages: 40, total_inference: 10, total_deps: 5 },
    ],
    { date: "2026-12-26", total_all_assets: 120, total_packages: 95, total_inference: 25, total_deps: 12 }
  );

  assert.deepEqual(merged, [
    { date: "2026-12-24", total_all_assets: 50, total_packages: 40, total_inference: 10, total_deps: 5 },
    { date: "2026-12-26", total_all_assets: 120, total_packages: 95, total_inference: 25, total_deps: 12 },
  ]);
});

test("buildChartSeries preserves release history in hybrid mode and handles daily-only fallback", () => {
  const releases = [
    { tag: "v2.0.0", published_at: "2026-09-10T00:00:00Z", downloads_all_assets: 100, downloads_packages: 100 },
    { tag: "v2.5.0", published_at: "2026-10-10T00:00:00Z", downloads_all_assets: 250, downloads_packages: 200 },
    { tag: "v2.6.0", published_at: "2026-12-26T00:30:00Z", downloads_all_assets: 20, downloads_packages: 20 },
  ];

  const hybridMode = buildChartSeries({
    history: [
      { date: "2026-12-25", total_all_assets: 330, total_inference: 190, total_deps: 95 },
      { date: "2026-12-26", total_all_assets: 350, total_inference: 200, total_deps: 100 },
    ],
    releases,
    totalInference: 200,
    inferencePublishedAt: "2026-10-01T00:00:00Z",
    totalDeps: 100,
    depsPublishedAt: "2026-09-15T00:00:00Z",
    updatedDate: "2026-12-26",
  });
  assert.equal(hybridMode.mode, "hybrid");
  assert.equal(hybridMode.seriesList.length, 3);
  // Historical releases before 2026-12-25 are preserved and clamped to the first daily snapshot (330);
  // releases on/after 2026-12-25 are captured via daily snapshots without double counting.
  assert.deepEqual(
    hybridMode.seriesList[0].points.map((p) => p.value),
    [100, 330, 330, 350]
  );
  assert.deepEqual(
    hybridMode.seriesList[1].points.map((p) => p.value),
    [0, 190, 200]
  );
  assert.deepEqual(
    hybridMode.seriesList[2].points.map((p) => p.value),
    [0, 95, 100]
  );

  // Full axis span stays across months rather than collapsing to Dec 25 -> Dec 26.
  const svg = renderDownloadsChartSvg({
    repo: "Menely/L-MPV",
    series: hybridMode,
    totals: { player: 350, inference: 200, deps: 100 },
    isDark: true,
  });
  assert.ok(svg.includes("October"));
  assert.ok(svg.includes("November"));
  assert.ok(svg.includes("December"));
  assert.ok(!svg.includes("Dec 25"));

  const dailyOnly = buildChartSeries({
    history: [
      { date: "2026-12-25", total_all_assets: 330, total_inference: 190, total_deps: 95 },
      { date: "2026-12-26", total_all_assets: 350, total_inference: 200, total_deps: 100 },
    ],
    releases: [],
    totalInference: 200,
    inferencePublishedAt: "2026-10-01T00:00:00Z",
    totalDeps: 100,
    depsPublishedAt: "2026-09-15T00:00:00Z",
    updatedDate: "2026-12-26",
  });
  assert.equal(dailyOnly.mode, "daily");
  assert.deepEqual(
    dailyOnly.seriesList[0].points.map((p) => p.value),
    [330, 350]
  );
  assert.deepEqual(
    dailyOnly.seriesList[1].points.map((p) => p.value),
    [190, 200]
  );
  assert.deepEqual(
    dailyOnly.seriesList[2].points.map((p) => p.value),
    [95, 100]
  );
});

test("escapeXml escapes all XML special characters", () => {
  assert.equal(escapeXml(`<a&b "c" 'd'>`), "&lt;a&amp;b &quot;c&quot; &apos;d&apos;&gt;");
});

test("renderDownloadsChartSvg renders all 3 labeled series in minimal Star History style", () => {
  const series = buildChartSeries({
    history: [
      { date: "2026-10-01", total_all_assets: 100, total_inference: 40, total_deps: 20 },
      { date: "2026-12-25", total_all_assets: 450, total_inference: 240, total_deps: 120 },
    ],
    releases: [],
    totalInference: 240,
    inferencePublishedAt: "2026-10-01T00:00:00Z",
    totalDeps: 120,
    depsPublishedAt: "2026-10-01T00:00:00Z",
    updatedDate: "2026-12-25",
  });
  for (const isDark of [true, false]) {
    const svg = renderDownloadsChartSvg({
      repo: "Menely/L-MPV",
      series,
      totals: { player: 450, inference: 240, deps: 120 },
      isDark,
    });
    assert.ok(!svg.includes("rgba("), "SVG must avoid rgba()");
    assert.ok(!svg.includes("linearGradient"), "minimal Star History style omits area gradient");
    assert.ok(svg.includes('filter="url(#sketch)"'), "should apply subtle hand-drawn filter");
    assert.ok(svg.includes("Player · 450"));
    assert.ok(svg.includes("AI engines · 240"));
    assert.ok(svg.includes("Dependencies · 120"));
    assert.ok(svg.includes("Total: 810"));
  }
});
