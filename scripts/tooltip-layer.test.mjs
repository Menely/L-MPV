import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/utils/tooltipLayer.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { shouldSuppressRedundantTooltip } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("suppresses native title tooltip when full label is already visible and unclipped", () => {
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "CR_Arabic",
      visibleText: "CR_Arabic",
      isClipped: false,
    }),
    true,
  );
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "  CR_Arabic\n  Track ",
      visibleText: "CR_Arabic   Track",
      isClipped: false,
    }),
    true,
  );
});

test("keeps tooltip for clipped text, truncated labels, icon-only controls, and hints", () => {
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "CR_Arabic",
      visibleText: "CR_Arabic",
      isClipped: true,
    }),
    false,
  );
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "CR_Spanish(Latin_America)",
      visibleText: "CR_Spanish(Latin_A...",
      isClipped: false,
    }),
    false,
  );
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "External subtitle file",
      visibleText: "",
      isClipped: false,
    }),
    false,
  );
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: false,
      tooltipText: "Hardware decoding with frame copy",
      visibleText: "Auto Copy",
      isClipped: false,
    }),
    false,
  );
});

test("keeps explicit data-tooltip even when text matches visible label", () => {
  assert.equal(
    shouldSuppressRedundantTooltip({
      hasExplicitTooltip: true,
      tooltipText: "CR_Arabic",
      visibleText: "CR_Arabic",
      isClipped: false,
    }),
    false,
  );
});
