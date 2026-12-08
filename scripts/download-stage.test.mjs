import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function transpileTs(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  });
  return `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`;
}

const [{ describeDownloadStage }, { en }, { ru }] = await Promise.all([
  import(transpileTs("../src/components/upscale/downloadStage.ts")),
  import(transpileTs("../src/i18n/locales/en.ts")),
  import(transpileTs("../src/i18n/locales/ru.ts")),
]);

const downloaderSource = readFileSync(
  new URL("../src-tauri/src/upscale/downloader.rs", import.meta.url),
  "utf8"
);

const ACTION_MAP = {
  Download: "download",
  Extract: "extract",
  Reuse: "reuse",
  Done: "done",
  Failed: "failed",
};

const COMPONENT_MAP = {
  Aji: "aji",
  Onnxruntime: "onnxruntime",
  Directml: "directml",
  TrtRuntime: "trtRuntime",
  Converter: "converter",
  TrtBuilder: "trtBuilder",
  DirectMlEngine: "DirectML",
  TensorRtEngine: "TensorRT",
};

const sentSteps = [
  ...downloaderSource.matchAll(
    /DownloadStep::new\(\s*DownloadStepAction::(\w+),\s*DownloadStepComponent::(\w+),\s*[^,]+,\s*[^,)]+/g
  ),
].map(([, action, component]) => ({
  action: ACTION_MAP[action],
  component: COMPONENT_MAP[component],
}));

const makePayload = (step, stage = "Backend log text") => ({
  engine: "TensorRT",
  stage,
  step,
  percent: 0,
  downloaded_bytes: 0,
  total_bytes: 0,
  is_finished: false,
});

test("downloader emits typed steps for every stage and no old 1/3 aji string", () => {
  assert.ok(sentSteps.length >= 15);
  assert.equal(
    downloaderSource.includes('"Скачивание базовых библиотек aji (1/3)..."'),
    false
  );
  for (const s of sentSteps) {
    assert.ok(s.action, "unmapped action");
    assert.ok(s.component, "unmapped component");
  }
});

test("describeDownloadStage translates every sent step in EN and RU without backend fallback", () => {
  for (const [langName, dict] of [
    ["en", en],
    ["ru", ru],
  ]) {
    const t = dict.settings.upscaling.downloadStage;
    for (const { action, component } of sentSteps) {
      const step = {
        action,
        component,
        index: 1,
        count: 4,
        arch: "sm89",
        gpu: "NVIDIA GeForce RTX 4090",
      };
      const text = describeDownloadStage(makePayload(step), t);
      assert.ok(text, `${langName}: missing text for ${action}/${component}`);
      assert.notEqual(text, "Backend log text", `${langName}: fell back for ${action}/${component}`);
      if (action === "download") {
        assert.notEqual(text, t.download(component, 1, 4), `${langName}: unmapped component ${component}`);
      }
      if (action === "extract") {
        assert.notEqual(text, t.extract(component), `${langName}: unmapped extract ${component}`);
      }
    }
  }
});

test("describeDownloadStage formats English stages and falls back cleanly without step", () => {
  const t = en.settings.upscaling.downloadStage;
  assert.equal(
    describeDownloadStage(makePayload({ action: "download", component: "trtRuntime", index: 2, count: 4 }), t),
    "Downloading NVIDIA TensorRT 11 runtime (2/4)…",
  );
  assert.equal(
    describeDownloadStage(makePayload({ action: "extract", component: "trtBuilder", index: 4, count: 4, arch: "ptx" }), t),
    "Unpacking universal TensorRT builder (ptx)…",
  );
  assert.equal(
    describeDownloadStage(makePayload({ action: "done", component: "TensorRT", index: 0, count: 0, arch: "sm89", gpu: "RTX 4090" }), t),
    "TensorRT engine installed for RTX 4090 (sm89)",
  );
  assert.equal(describeDownloadStage(makePayload(null, "legacy"), t), "legacy");
  assert.equal(describeDownloadStage(null, t), null);
});
