import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/player/seek-indicator/seekRulerPhysics.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const {
  SEEK_RULER_GEOMETRY,
  createSeekRulerState,
  triggerSeekRulerImpulse,
  stepSeekRuler,
  evaluateTickWake,
  getSeekTickX,
  getSeekNeedleX,
} = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function simulate(hz, durationMs, repeatedAtMs = []) {
  const state = createSeekRulerState();
  triggerSeekRulerImpulse(state, false, true);
  const dtMs = 1000 / hz;
  const totalFrames = Math.round(durationMs / dtMs);
  let nextTapIdx = 0;
  for (let i = 1; i <= totalFrames; i++) {
    const elapsed = i * dtMs;
    while (nextTapIdx < repeatedAtMs.length && elapsed >= repeatedAtMs[nextTapIdx]) {
      triggerSeekRulerImpulse(state, true, true);
      nextTapIdx += 1;
    }
    stepSeekRuler(state, dtMs, true);
  }
  return state;
}

test("seek ruler sweep stays consistent across 60/120/144/240 Hz", () => {
  const ref = simulate(60, 250);
  assert.ok(ref.progress > 0.85 && ref.progress <= 1);
  assert.ok(ref.energy > 0.05);
  for (const hz of [120, 144, 240]) {
    const cur = simulate(hz, 250);
    assert.ok(Math.abs(cur.progress - ref.progress) < 1e-3, `progress diverged at ${hz}Hz`);
    assert.ok(Math.abs(cur.momentum - ref.momentum) < 1e-3, `momentum diverged at ${hz}Hz`);
    assert.ok(Math.abs(cur.energy - ref.energy) < 1e-3, `energy diverged at ${hz}Hz`);
  }
});

test("repeated taps stack momentum and launch a fresh sweep before settling cleanly", () => {
  const single = simulate(60, 100);
  const burst = simulate(60, 100, [30, 60]);
  assert.ok(burst.momentum > single.momentum, "rapid repeated taps must increase momentum");
  assert.ok(burst.energy >= single.energy, "rapid repeated taps must sustain higher wake energy");

  const state = createSeekRulerState();
  triggerSeekRulerImpulse(state, false, true);
  let settled = false;
  for (let i = 0; i < 150; i++) {
    settled = stepSeekRuler(state, 16.6667, true);
    if (settled) break;
  }
  assert.equal(settled, true);
  assert.equal(state.progress, 1);
  assert.equal(state.velocity, 0);
  assert.equal(state.momentum, 0);
  assert.equal(state.energy, 0);
});

test("directional tick wake stretches longer behind the needle than ahead", () => {
  const needleX = 60;
  const behind = evaluateTickWake(needleX - 18, needleX, 0.9, 0.8);
  const ahead = evaluateTickWake(needleX + 18, needleX, 0.9, 0.8);
  assert.ok(behind > 0.25, `expected strong wake behind needle, got ${behind}`);
  assert.equal(ahead, 0, "ticks far ahead of needle should stay tight");
  assert.equal(evaluateTickWake(needleX, needleX, 0, 0), 0);
});

test("reduced motion settles immediately with zero energy and geometry stays bounded", () => {
  const state = createSeekRulerState();
  triggerSeekRulerImpulse(state, false, false);
  assert.equal(state.progress, 1);
  assert.equal(state.energy, 0);
  assert.equal(stepSeekRuler(state, 16, false), true);

  assert.equal(getSeekTickX(0), SEEK_RULER_GEOMETRY.padX);
  assert.equal(
    getSeekTickX(SEEK_RULER_GEOMETRY.tickCount - 1),
    SEEK_RULER_GEOMETRY.viewBoxWidth - SEEK_RULER_GEOMETRY.padX,
  );
  assert.equal(getSeekNeedleX(-1), SEEK_RULER_GEOMETRY.padX);
  assert.equal(
    getSeekNeedleX(2),
    SEEK_RULER_GEOMETRY.viewBoxWidth - SEEK_RULER_GEOMETRY.padX,
  );
});
