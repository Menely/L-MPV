import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/utils/mediaInfoParser.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { parseMediaInfoLines } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const SAMPLE_REPORT = [
  "General",
  "Format                                   : Matroska",
  "Overall bit rate                         : 12.4 Mb/s",
  "",
  "Video",
  "Format                                   : HEVC",
  "Bit rate                                 : 10.2 Mb/s",
  "Maximum bit rate                         : 40.0 Mb/s",
  "Minimum bit rate                         : 1.2 Mb/s",
  "Width                                    : 1 440 pixels",
  "Height                                   : 1 080 pixels",
  "",
  "Audio",
  "Format                                   : AAC LC",
  "Bit rate                                 : 192 kb/s",
  "Maximum bit rate                         : 320 kb/s",
].join("\n");

test("parseMediaInfoLines keeps Maximum bit rate when no hiddenKeys are passed", () => {
  const report = parseMediaInfoLines(SAMPLE_REPORT, true);
  const video = report.sections.find((s) => s.title === "Видео");
  assert.ok(video);
  assert.ok(video.rows.some((r) => r.key === "Максимальный битрейт"));
  assert.equal(video.rows.length, 6);
});

test("parseMediaInfoLines omits Maximum bit rate across sections in Russian and English", () => {
  for (const useRussian of [true, false]) {
    const report = parseMediaInfoLines(SAMPLE_REPORT, useRussian, {
      hiddenKeys: ["Maximum bit rate"],
    });
    for (const sec of report.sections) {
      assert.equal(
        sec.rows.some(
          (r) => r.key === "Maximum bit rate" || r.key === "Максимальный битрейт"
        ),
        false
      );
    }
    const video = report.sections[1];
    assert.equal(video.rows.length, 5);
    assert.ok(!report.rawText.includes("Maximum bit rate"));
    assert.ok(!report.rawText.includes("Максимальный битрейт"));
    assert.ok(!report.cleanText.includes("40.0 Mb/s"));
    assert.ok(!report.cleanText.includes("320 kb/s"));
    assert.ok(
      video.rows.some((r) => r.key === (useRussian ? "Битрейт" : "Bit rate"))
    );
    assert.ok(
      video.rows.some((r) => r.key === (useRussian ? "Минимальный битрейт" : "Minimum bit rate"))
    );
  }
});
