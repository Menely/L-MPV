import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/motion/gooeyGeometry.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const {
  buildGooeyTrajectories,
  evaluateGooeyFrame,
  GOOEY_DROPLET_COUNT,
  GOOEY_DURATION_MS,
  parseCssColorToRgbAlpha,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("parseCssColorToRgbAlpha extracts exact rgb and alpha without brightness jump", () => {
  assert.deepEqual(parseCssColorToRgbAlpha("rgba(127, 199, 255, 0.16)"), {
    rgb: "rgb(127, 199, 255)",
    alpha: 0.16,
  });
  assert.deepEqual(parseCssColorToRgbAlpha("rgb(255 160 80 / 22%)"), {
    rgb: "rgb(255, 160, 80)",
    alpha: 0.22,
  });
  assert.deepEqual(parseCssColorToRgbAlpha("transparent", 0.18), {
    rgb: "rgb(127, 199, 255)",
    alpha: 0.18,
  });
});

test("buildGooeyTrajectories distributes wake drops evenly across top/middle/bottom inside card bounds", () => {
  const fromRect = { left: 4, top: 6, width: 90, height: 30, borderRadius: 10 };
  const toRect = { left: 98, top: 6, width: 90, height: 30, borderRadius: 10 };

  const trajs1 = buildGooeyTrajectories(fromRect, toRect, 1);
  const trajs2 = buildGooeyTrajectories(fromRect, toRect, 2);

  assert.equal(trajs1.length, GOOEY_DROPLET_COUNT);

  const wakes = trajs1.filter((t) => t.kind === "wake");
  const orbits = trajs1.filter((t) => t.kind === "orbit");
  assert.equal(wakes.length, 7);
  assert.equal(orbits.length, GOOEY_DROPLET_COUNT - 7);

  const centerY = fromRect.top + fromRect.height / 2;
  const upperWakes = wakes.filter((w) => w.cp1Y < centerY - 4 || w.cp2Y < centerY - 4);
  const lowerWakes = wakes.filter((w) => w.cp1Y > centerY + 4 || w.cp2Y > centerY + 4);
  assert.ok(upperWakes.length >= 3);
  assert.ok(lowerWakes.length >= 3);

  // Different switch seeds vary trajectories organically.
  assert.notEqual(trajs1[7].endX, trajs2[7].endX);
  assert.notEqual(trajs1[0].cp1Y, trajs2[0].cp1Y);

  // Every active droplet stays strictly inside the union rail bounds throughout flight.
  const minLeft = Math.min(fromRect.left, toRect.left);
  const maxRight = Math.max(fromRect.left + fromRect.width, toRect.left + toRect.width);
  const minTop = Math.min(fromRect.top, toRect.top);
  const maxBottom = Math.max(fromRect.top + fromRect.height, toRect.top + toRect.height);

  for (let ms = 60; ms <= 540; ms += 60) {
    const pose = evaluateGooeyFrame(fromRect, toRect, ms, trajs1);
    for (const d of pose.droplets) {
      if (d.r > 0) {
        assert.ok(d.cx >= minLeft && d.cx <= maxRight);
        assert.ok(d.cy >= minTop && d.cy <= maxBottom);
      }
    }
  }

  // Landing rim waves must populate both top and bottom borders evenly.
  const waveFrame = evaluateGooeyFrame(fromRect, toRect, 240, trajs1);
  const topRimDrops = waveFrame.droplets.slice(7).filter((d) => d.r > 0 && d.cy < centerY - 8);
  const bottomRimDrops = waveFrame.droplets.slice(7).filter((d) => d.r > 0 && d.cy > centerY + 8);
  assert.ok(topRimDrops.length >= 3);
  assert.ok(bottomRimDrops.length >= 3);
  assert.equal(waveFrame.done, false);
  assert.ok(waveFrame.groupAlphaMultiplier > 1);

  const end = evaluateGooeyFrame(fromRect, toRect, GOOEY_DURATION_MS, trajs1);
  assert.equal(end.done, true);
  assert.equal(end.pill.left, toRect.left);
  assert.equal(end.pill.width, toRect.width);
  assert.equal(end.groupAlphaMultiplier, 1);
});

test("buildGooeyTrajectories supports vertical rail transitions uniformly inside bounds", () => {
  const topRect = { left: 8, top: 8, width: 120, height: 32, borderRadius: 10 };
  const bottomRect = { left: 8, top: 48, width: 120, height: 32, borderRadius: 10 };

  const trajs = buildGooeyTrajectories(topRect, bottomRect, 3);
  const centerX = topRect.left + topRect.width / 2;
  const wakes = trajs.filter((t) => t.kind === "wake");

  assert.ok(wakes.some((w) => w.cp1X < centerX - 15));
  assert.ok(wakes.some((w) => w.cp1X > centerX + 15));
  assert.ok(wakes.every((w) => w.cp1X >= topRect.left && w.cp1X <= topRect.left + topRect.width));

  const mid = evaluateGooeyFrame(topRect, bottomRect, 140, trajs);
  assert.ok(mid.pill.top > topRect.top);
  assert.ok(mid.pill.height > topRect.height);
});
