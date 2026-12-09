import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/components/player/playlistScroll.ts", import.meta.url),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { computePlaylistRevealScrollTop } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("returns null when active row is already visible inside viewport", () => {
  assert.equal(
    computePlaylistRevealScrollTop({
      itemTop: 132,
      rowHeight: 44,
      scrollTop: 88,
      clientHeight: 400,
      scrollHeight: 1200,
    }),
    null,
  );
});

const stateSource = readFileSync(
  new URL("../src/utils/playlistState.ts", import.meta.url),
  "utf8",
);
const stateOut = ts.transpileModule(stateSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { arePlaylistsEqual, updatePlaylistCurrentForPath } = await import(
  `data:text/javascript;base64,${Buffer.from(stateOut.outputText).toString("base64")}`
);

test("arePlaylistsEqual detects identical lists and real diffs", () => {
  const listA = [
    { index: 0, filename: "ep1.mkv", title: "Ep 1", current: true },
    { index: 1, filename: "ep2.mkv", title: "Ep 2", current: false },
  ];
  const listSame = listA.map((item) => ({ ...item }));
  const listDiffCurrent = [
    { index: 0, filename: "ep1.mkv", title: "Ep 1", current: false },
    { index: 1, filename: "ep2.mkv", title: "Ep 2", current: true },
  ];
  assert.equal(arePlaylistsEqual(listA, listSame), true);
  assert.equal(arePlaylistsEqual(listA, listDiffCurrent), false);
});

test("updatePlaylistCurrentForPath switches current item optimistically without clearing list", () => {
  const list = [
    { index: 0, filename: "ep1.mkv", title: "Ep 1", current: true },
    { index: 1, filename: "ep2.mkv", title: "Ep 2", current: false },
  ];
  const next = updatePlaylistCurrentForPath(list, "ep2.mkv");
  assert.deepEqual(next.map((i) => i.current), [false, true]);
  // Unmatched external file keeps existing array until backend returns new playlist
  assert.equal(updatePlaylistCurrentForPath(list, "other.mkv"), list);
});

test("centers off-screen active row and clamps to valid scroll bounds", () => {
  assert.equal(
    computePlaylistRevealScrollTop({
      itemTop: 600,
      rowHeight: 44,
      scrollTop: 0,
      clientHeight: 400,
      scrollHeight: 1200,
    }),
    422,
  );
  assert.equal(
    computePlaylistRevealScrollTop({
      itemTop: 1100,
      rowHeight: 44,
      scrollTop: 0,
      clientHeight: 400,
      scrollHeight: 1200,
    }),
    800,
  );
  assert.equal(
    computePlaylistRevealScrollTop({
      itemTop: 0,
      rowHeight: 44,
      scrollTop: 200,
      clientHeight: 400,
      scrollHeight: 1200,
    }),
    0,
  );
});
