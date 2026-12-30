import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/player/volume-indicator/elasticRibbon.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const {
  OVERLAY_RIBBON_GEOMETRY,
  createElasticRibbonScratch,
  createElasticRibbonState,
  applyBoundaryPulse,
  stepElasticRibbon,
  evaluateBulgeProfile,
  buildElasticRibbonPath,
  getBoostAccentColor,
} = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const GEOM = OVERLAY_RIBBON_GEOMETRY;

function simulate(start, target, durationMs, hz) {
  const state = createElasticRibbonState(start);
  const dtMs = 1000 / hz;
  const frames = Math.round(durationMs / dtMs);
  for (let i = 0; i < frames; i++) {
    stepElasticRibbon(state, target, dtMs, true);
  }
  return state;
}

test("elastic ribbon matches across 60/120/144/240 Hz with peak locked to fill edge", () => {
  // 250 ms divides evenly at 60 (15), 120 (30), 144 (36), and 240 Hz (60).
  const ref = simulate(85, 15, 250, 60);
  assert.ok(ref.bulgeAmp > 0.08, `expected visible decay bulge at 250ms, got ${ref.bulgeAmp}`);
  assert.equal(ref.bulgeVol, ref.fillVol, "bulge peak must stay strictly locked to fill edge");
  assert.ok(ref.dirBias < -0.05, `expected right-stretching tail on volume drop, got ${ref.dirBias}`);
  for (const hz of [120, 144, 240]) {
    const cur = simulate(85, 15, 250, hz);
    assert.ok(Math.abs(cur.fillVol - ref.fillVol) < 1e-6, `fillVol diverged at ${hz}Hz`);
    assert.ok(Math.abs(cur.bulgeVol - ref.bulgeVol) < 1e-6, `bulgeVol diverged at ${hz}Hz`);
    assert.ok(Math.abs(cur.bulgeAmp - ref.bulgeAmp) < 1e-3, `bulgeAmp diverged at ${hz}Hz`);
    assert.ok(Math.abs(cur.dirBias - ref.dirBias) < 1e-3, `dirBias diverged at ${hz}Hz`);
  }
});

test("elastic ribbon locks peak to fill cut, trails tail backward, and relaxes flat", () => {
  const dropState = simulate(90, 15, 80, 60);
  assert.equal(dropState.bulgeVol, dropState.fillVol);
  assert.ok(dropState.dirBias < -0.2, "tail must stretch right when moving left");
  assert.ok(dropState.bulgeAmp > 0.3);

  const riseState = simulate(15, 90, 80, 60);
  assert.equal(riseState.bulgeVol, riseState.fillVol);
  assert.ok(riseState.dirBias > 0.2, "tail must stretch left when moving right");
  assert.ok(riseState.bulgeAmp > 0.3);

  const settled = simulate(15, 90, 1200, 60);
  assert.equal(settled.fillVol, 90);
  assert.equal(settled.bulgeVol, 90);
  assert.equal(settled.bulgeVel, 0);
  assert.equal(settled.bulgeAmp, 0);
  assert.equal(settled.dirBias, 0);
});

test("small single wheel step (5%) still triggers a subtle visible bulge", () => {
  const step = simulate(50, 55, 60, 60);
  assert.ok(step.bulgeAmp > 0.08 && step.bulgeAmp < 0.65);
  assert.equal(step.bulgeVol, step.fillVol);
});

test("off/reduced motion settles immediately with zero bulge", () => {
  const state = createElasticRibbonState(20);
  const settled = stepElasticRibbon(state, 100, 16, false);
  assert.equal(settled, true);
  assert.equal(state.fillVol, 100);
  assert.equal(state.bulgeVol, 100);
  assert.equal(state.bulgeVel, 0);
  assert.equal(state.bulgeAmp, 0);
  assert.equal(state.dirBias, 0);
});

test("bulge profile is symmetric, rounded at the peak, and zero at edges", () => {
  assert.ok(Math.abs(evaluateBulgeProfile(0, 50) - 1) < 1e-9);
  assert.equal(evaluateBulgeProfile(50, 50), 0);
  assert.equal(evaluateBulgeProfile(70, 50), 0);
  assert.equal(evaluateBulgeProfile(-20, 50), evaluateBulgeProfile(20, 50));
  assert.ok(evaluateBulgeProfile(25, 50) > 0.15 && evaluateBulgeProfile(25, 50) < 0.45);
});

test("SVG path stays well-formed when idle and when bulging at track boundaries", () => {
  const flat = buildElasticRibbonPath(createElasticRibbonState(50), GEOM);
  assert.ok(flat.startsWith("M ") && flat.endsWith("Z") && !flat.includes("NaN"));

  for (const [start, target] of [[80, 0], [20, 150], [100, 30]]) {
    const mid = simulate(start, target, 100, 60);
    const d = buildElasticRibbonPath(mid, GEOM);
    assert.ok(d.startsWith("M ") && d.endsWith("Z") && !d.includes("NaN"), `bad path for ${start}->${target}`);
  }

  assert.equal(getBoostAccentColor(100), "rgb(245, 158, 11)");
  assert.equal(getBoostAccentColor(150), "rgb(251, 113, 133)");
});

test("reusable scratch buffer matches unbuffered path and handles invalid inputs", () => {
  const scratch = createElasticRibbonScratch();
  const mid = simulate(95, 10, 120, 60);
  const direct = buildElasticRibbonPath(mid, GEOM);
  const buffered = buildElasticRibbonPath(mid, GEOM, scratch);
  assert.equal(buffered, direct);
  assert.ok(scratch.parts.length > 10);

  const badState = createElasticRibbonState(Number.NaN);
  assert.equal(badState.fillVol, 0);
  stepElasticRibbon(badState, 500, Number.POSITIVE_INFINITY, false);
  assert.equal(badState.fillVol, 150);
  stepElasticRibbon(badState, -50, -10, false);
  assert.equal(badState.fillVol, 0);
});

test("applyBoundaryPulse triggers only at clamped boundaries and settles cleanly", () => {
  const mid = createElasticRibbonState(50);
  applyBoundaryPulse(mid, 50);
  assert.equal(mid.bulgeAmp, 0);
  assert.equal(mid.bulgeVel, 0);

  for (const [edge, expectedVelSign, expectedBiasSign] of [[0, 1, -1], [150, -1, 1]]) {
    const state = createElasticRibbonState(edge);
    applyBoundaryPulse(state, edge);
    assert.ok(state.bulgeAmp >= 0.34);
    assert.equal(Math.sign(state.bulgeVel), expectedVelSign);
    assert.equal(Math.sign(state.dirBias), expectedBiasSign);

    let settled = false;
    for (let i = 0; i < 40; i++) {
      settled = stepElasticRibbon(state, edge, 16.6667, true);
      if (settled) break;
    }
    assert.equal(settled, true, `expected boundary pulse at ${edge} to settle within ~667ms`);
    assert.equal(state.bulgeAmp, 0);
    assert.equal(state.bulgeVol, edge);
    assert.equal(state.bulgeVel, 0);
    assert.equal(state.dirBias, 0);
  }
});
