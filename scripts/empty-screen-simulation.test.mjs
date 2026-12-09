import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const moduleCache = new Map();

function loadTsModule(relPath) {
  const fullPath = path.resolve(rootDir, relPath);
  if (moduleCache.has(fullPath)) {
    return moduleCache.get(fullPath);
  }
  const exports = {};
  moduleCache.set(fullPath, exports);
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const sandbox = {
    exports,
    module: { exports },
    Int32Array,
    Float32Array,
    Uint8Array,
    Uint8ClampedArray,
    Math,
    Number,
    console,
    require: (spec) => {
      if (spec.startsWith(".")) {
        const target = path.resolve(path.dirname(fullPath), `${spec}.ts`);
        return loadTsModule(target);
      }
      throw new Error(`Unexpected external import in pure module: ${spec}`);
    },
  };
  vm.runInNewContext(outputText, sandbox, { filename: fullPath });
  return sandbox.module.exports;
}

const simMod = loadTsModule("src/components/player/empty-screen/dotGridSimulation.ts");
const shaderMod = loadTsModule("src/components/player/empty-screen/etherBrandShader.ts");
const paletteMod = loadTsModule("src/components/player/empty-screen/themePalette.ts");

test("Dot Grid builds center-weighted nodes and prunes corners outside radial mask", () => {
  const state = simMod.createDotGridSimulation(1280, 750);
  assert.ok(state.nodes.length > 100);
  assert.ok(
    state.nodes.length < state.rows * state.cols,
    "Perimeter corners hidden by vignette mask should be pruned",
  );

  let centerNode = state.nodes[0];
  let edgeNode = state.nodes[0];
  for (const node of state.nodes) {
    const dist = Math.hypot(node.hx - 640, node.hy - 750 * 0.43);
    if (dist < Math.hypot(centerNode.hx - 640, centerNode.hy - 750 * 0.43)) {
      centerNode = node;
    }
    if (dist > Math.hypot(edgeNode.hx - 640, edgeNode.hy - 750 * 0.43)) {
      edgeNode = node;
    }
  }
  assert.ok(centerNode.baseSize > edgeNode.baseSize * 1.5);
});

test("Dot Grid cursor flick displaces nodes, couples neighbors, and settles back to 0 FPS rest", () => {
  const state = simMod.createDotGridSimulation(1280, 750);
  const pointer = { x: 640, y: 360, vx: 900, vy: -450, active: true };

  const activeDuringMove = simMod.stepDotGridSimulation(state, pointer, 1 / 60);
  assert.equal(activeDuringMove, true);

  const maxOffset = Math.max(...state.nodes.map((n) => Math.hypot(n.ox, n.oy)));
  const maxEnergy = Math.max(...state.nodes.map((n) => n.energy));
  assert.ok(maxOffset > 0.2, "Nearby nodes must displace under cursor field");
  assert.ok(maxEnergy > 0.2, "Nearby nodes must energize under cursor field");

  // Deactivate pointer and run until spring-damper mesh reaches rest
  pointer.active = false;
  pointer.vx = 0;
  pointer.vy = 0;
  let running = true;
  let frames = 0;
  while (running && frames < 240) {
    running = simMod.stepDotGridSimulation(state, pointer, 1 / 60);
    frames++;
  }
  assert.equal(running, false, "Simulation must reach equilibrium and stop RAF");
  assert.equal(state.settled, true);
  for (const node of state.nodes) {
    assert.equal(node.ox, 0);
    assert.equal(node.oy, 0);
    assert.equal(node.energy, 0);
  }
});

test("Dot Grid stops RAF even when cursor remains parked inside the window", () => {
  const state = simMod.createDotGridSimulation(960, 540);
  const pointer = { x: 480, y: 270, vx: 300, vy: 150, active: true };

  let running = true;
  let frames = 0;
  while (running && frames < 300) {
    running = simMod.stepDotGridSimulation(state, pointer, 1 / 60);
    frames++;
  }
  assert.equal(running, false, "Parked cursor must converge to static equilibrium (0 FPS)");
  assert.equal(state.settled, true);
});

test("Dot Grid shockwaves propagate consistently across 60/120/240 Hz and settle", () => {
  const peakOffsetsByHz = [];
  for (const hz of [60, 120, 240]) {
    const state = simMod.createDotGridSimulation(1000, 600);
    const pointer = { x: 0, y: 0, vx: 0, vy: 0, active: false };
    simMod.spawnDotGridShockwave(state, 500, 300, 1);

    const steps = Math.round(0.25 * hz);
    for (let s = 0; s < steps; s++) {
      simMod.stepDotGridSimulation(state, pointer, 1 / hz);
    }
    const avgOffset =
      state.nodes.reduce((acc, n) => acc + Math.hypot(n.ox, n.oy), 0) /
      state.nodes.length;
    peakOffsetsByHz.push(avgOffset);
  }

  assert.ok(peakOffsetsByHz[0] > 0.05);
  assert.ok(Math.abs(peakOffsetsByHz[0] - peakOffsetsByHz[1]) < 0.08);
  assert.ok(Math.abs(peakOffsetsByHz[1] - peakOffsetsByHz[2]) < 0.05);
});

test("Liquid Ether mask builder packs crisp alpha channels and smooth 3D bevel dome", () => {
  const w = 32;
  const h = 32;
  const letters = new Uint8ClampedArray(w * h * 4);
  const hyphen = new Uint8ClampedArray(w * h * 4);

  for (let y = 8; y < 24; y++) {
    for (let x = 8; x < 24; x++) {
      letters[(y * w + x) * 4 + 3] = 255;
    }
  }
  hyphen[(4 * w + 4) * 4 + 3] = 200;

  const packed = shaderMod.buildEtherMaskPixels(letters, hyphen, w, h);
  const centerIdx = (16 * w + 16) * 4;
  const edgeIdx = (8 * w + 16) * 4;
  const hyphenIdx = (4 * w + 4) * 4;

  assert.equal(packed[centerIdx], 255, "R channel stores letter alpha");
  assert.equal(packed[hyphenIdx + 1], 200, "G channel stores hyphen alpha");
  assert.ok(
    packed[centerIdx + 2] > packed[edgeIdx + 2],
    "B channel forms a domed bevel heightfield higher in stroke interior than at edge",
  );
  assert.ok(packed[edgeIdx + 2] > 0, "Bevel dome smoothly ramps across stroke edge");
});

test("CSS palette parser handles hex and rgb/rgba syntax safely", () => {
  const fb = { r: 1, g: 2, b: 3 };
  assert.deepEqual({ ...paletteMod.parseCssColor("#7fc7ff", fb) }, { r: 127, g: 199, b: 255 });
  assert.deepEqual({ ...paletteMod.parseCssColor("#f80", fb) }, { r: 255, g: 136, b: 0 });
  assert.deepEqual({ ...paletteMod.parseCssColor("rgba(246, 196, 158, 0.9)", fb) }, {
    r: 246,
    g: 196,
    b: 158,
  });
  assert.deepEqual({ ...paletteMod.parseCssColor("invalid", fb) }, fb);
});
