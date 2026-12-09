import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/player/time-display/timeDigitTokens.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { tokenizeTimeText, collectChangedDigits } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("tokenizeTimeText separates static punctuation and aligns right-to-left digit places per cluster", () => {
  const tokens = tokenizeTimeText("00:59 / 24:00");
  const digits = tokens.filter((t) => t.kind === "digit");
  const statics = tokens.filter((t) => t.kind === "static");

  assert.equal(digits.length, 8);
  assert.deepEqual(
    digits.map((d) => [d.key, d.char]),
    [
      ["g0-p3", "0"],
      ["g0-p2", "0"],
      ["g0-p1", "5"],
      ["g0-p0", "9"],
      ["g1-p3", "2"],
      ["g1-p2", "4"],
      ["g1-p1", "0"],
      ["g1-p0", "0"],
    ],
  );
  assert.equal(statics.map((s) => s.char).join(""), ": / :");
});

test("collectChangedDigits flags only digits that changed across a minute and hour rollover", () => {
  const prev = tokenizeTimeText("09:59 / 1:00:00");
  const next = tokenizeTimeText("10:00 / 1:00:00");
  const changed = collectChangedDigits(prev, next);

  assert.deepEqual(Array.from(changed.entries()), [
    ["g0-p3", "0"],
    ["g0-p2", "9"],
    ["g0-p1", "5"],
    ["g0-p0", "9"],
  ]);
});

test("tokenizeTimeText preserves finish_time prefix and handles negative countdown", () => {
  const finish = tokenizeTimeText("Конец в 22:15");
  const finishNext = tokenizeTimeText("Конец в 22:16");
  const finishChanged = collectChangedDigits(finish, finishNext);
  assert.deepEqual(Array.from(finishChanged.entries()), [["g0-p0", "5"]]);

  const rem = tokenizeTimeText("-23:45");
  const remNext = tokenizeTimeText("-23:44");
  const remChanged = collectChangedDigits(rem, remNext);
  assert.deepEqual(Array.from(remChanged.entries()), [["g0-p0", "5"]]);
});

test("tokenizeTimeText handles empty text safely", () => {
  assert.deepEqual(tokenizeTimeText(""), []);
});
