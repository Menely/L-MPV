const assert = require("node:assert/strict");
const esbuild = require("esbuild");
const compiled = esbuild.buildSync({
  entryPoints: ["src/components/settings/lib/cacheRingGeometry.ts"], bundle: true,
  write: false, platform: "node", format: "cjs",
});
const scope = { exports: {} };
new Function("module", "exports", compiled.outputFiles[0].text)(scope, scope.exports);
const { cacheRingSegments, roundedCacheArc } = scope.exports;
const close = (a, b) => assert(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

// 1. Empty and zero categories
assert.deepEqual(cacheRingSegments([]), []);
assert.deepEqual(cacheRingSegments([0, 0]), []);
assert.deepEqual(cacheRingSegments([42]), [{ index: 0, start: 0, size: 360 }]);

// 2. All positive categories are included (even sub-pixel slices)
assert.deepEqual(
  cacheRingSegments([1000, 0.001, 30]).map(segment => segment.index),
  [0, 1, 2],
  "all positive slices get visible guaranteed minimum sectors"
);

// 3. Distribution geometry and gap checks
for (const weights of [
  [100, 1],
  [327100000, 7200000, 3100000, 68000, 3500],
  [1e9, 1e-6, 1, 7, 10, 300, 2],
  [62, 3500, 44000, 540000, 1000000, 8400000, 390000000],
]) {
  const segments = cacheRingSegments(weights);
  const positiveWeights = weights
    .map((w, index) => ({ w, index }))
    .filter(item => item.w > 0 && Number.isFinite(item.w));
  assert.equal(segments.length, positiveWeights.length);

  const arcTotal = segments.reduce((sum, segment) => sum + segment.size, 0);
  const gap = segments.length > 1
    ? segments[1].start - segments[0].start - segments[0].size
    : 0;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    assert(segment.size > 0, "segment size must be positive");

    // Gap between segments is strictly uniform, including wrap-around
    const next = segments[(i + 1) % segments.length];
    const actualGap = (next.start + (i === segments.length - 1 ? 360 : 0)) - (segment.start + segment.size);
    close(actualGap, gap);

    // Arc path builds without errors or NaN/Infinity
    const path = roundedCacheArc(segment.start, segment.size);
    assert(path.length > 0);
    assert(!/NaN|Infinity/.test(path), `path contains NaN/Infinity: ${path}`);
  }

  // Total sum of arcs and gaps equals exactly 360°
  close(arcTotal + gap * segments.length, 360);
}

// 4. Edge cases for arc path geometry
assert(!/NaN|Infinity/.test(roundedCacheArc(0, 0)));
assert(!/NaN|Infinity/.test(roundedCacheArc(12, 1e-9)));
assert(!/NaN|Infinity/.test(roundedCacheArc(45, 6.5)));
assert(!/NaN|Infinity/.test(roundedCacheArc(90, 270)));

console.log("PASS equal cache ring gaps, guaranteed sectors for micro-caches, and robust rounded arcs");
