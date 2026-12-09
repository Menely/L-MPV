import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/common/rolling-digits/numericDigitTokens.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { tokenizeNumericText, collectChangedNumericDigits } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("tokenizeNumericText aligns integer places right-to-left across width transitions", () => {
  const prev = tokenizeNumericText("95%");
  const next = tokenizeNumericText("100%");
  const changed = collectChangedNumericDigits(prev, next);

  assert.deepEqual(
    next.map((t) => [t.key, t.char]),
    [
      ["i2", "1"],
      ["i1", "0"],
      ["i0", "0"],
      ["s-0", "%"],
    ],
  );
  assert.deepEqual(Array.from(changed.entries()), [
    ["i1", "9"],
    ["i0", "5"],
  ]);
});

test("tokenizeNumericText anchors decimal places left-to-right so integer digits do not roll", () => {
  const prev = tokenizeNumericText("1.25x");
  const next = tokenizeNumericText("1.5x");
  const changed = collectChangedNumericDigits(prev, next);

  assert.deepEqual(
    prev.filter((t) => t.kind === "digit").map((t) => [t.key, t.char]),
    [
      ["i0", "1"],
      ["f0", "2"],
      ["f1", "5"],
    ],
  );
  assert.deepEqual(Array.from(changed.entries()), [["f0", "2"]]);
});

test("tokenizeNumericText handles empty text safely", () => {
  assert.deepEqual(tokenizeNumericText(""), []);
});
