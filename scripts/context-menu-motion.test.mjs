import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/player/contextMenu/menuIconMotion.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { getMenuIconMotion } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("getMenuIconMotion maps semantic item ids and preserves explicit overrides", () => {
  assert.equal(getMenuIconMotion("settings"), "spin");
  assert.equal(getMenuIconMotion("rotation"), "rotate-90");
  assert.equal(getMenuIconMotion("open_file"), "morph");
  assert.equal(getMenuIconMotion("chapters"), "morph");
  assert.equal(getMenuIconMotion("presets"), "morph");
  assert.equal(getMenuIconMotion("aspect_ratio"), "pop");
  assert.equal(getMenuIconMotion("speed"), "pop");
  assert.equal(getMenuIconMotion("heatmap"), "pop");
  assert.equal(getMenuIconMotion("unknown_sub_item"), "pop");
  assert.equal(getMenuIconMotion("settings", "morph"), "morph");
});
