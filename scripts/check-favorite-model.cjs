const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const esbuild = require("esbuild");

const storage = new Map();
const localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
};
const runtime = { localStorage };

function loadModule(path, imports = {}) {
  const { code } = esbuild.transformSync(fs.readFileSync(path, "utf8"), {
    format: "cjs",
    loader: "ts",
  });
  const module = { exports: {} };
  const requireImport = (id) => {
    assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
    return imports[id];
  };
  vm.runInNewContext(code, { ...runtime, module, exports: module.exports, require: requireImport });
  return module.exports;
}

async function verifyFavoriteHotkey() {
  const favorite = loadModule("src/utils/favoriteModel.ts");
  favorite.toggleFavoriteModel("test.onnx");
  assert.equal(favorite.getFavoriteModel(), "test.onnx");
  favorite.toggleFavoriteModel("test.onnx");
  assert.equal(favorite.getFavoriteModel(), "");
  favorite.setFavoriteModel("test.onnx");

  let fail = true;
  const switches = [];
  const notifications = [];
  const events = [];
  Object.assign(runtime, {
    console: { error() {} },
    Event: class { constructor(type) { this.type = type; } },
    window: { dispatchEvent: (event) => events.push(event.type) },
  });
  const { toggleFavoriteUpscaleModel } = loadModule("src/player/actions/upscale.ts", {
    "../../utils/favoriteModel": favorite,
    "../../utils/upscaleCompatibility": loadModule("src/utils/upscaleCompatibility.ts"),
    "@tauri-apps/api/core": {
      async invoke(command, args) {
        if (command === "scan_onnx_models") {
          return [{ filename: "test.onnx", display_name: "Test", slot: 1001 }];
        }
        assert.equal(command, "switch_upscale_network_hotkey");
        if (fail) throw new Error("backend failure");
        switches.push(args.slot);
      },
    },
  });
  const dict = {
    settings: { upscaling: {} },
    osd: {
      upscaleNoFavorite: "none",
      upscaleFavoriteNotFound: (name) => name,
      upscaleOff: "off",
      upscaleModel: (name) => name,
      upscaleError: (reason) => reason,
    },
  };
  const toggle = () => toggleFavoriteUpscaleModel(dict, (...args) => notifications.push(args));

  await toggle();
  assert.equal(storage.has("l-mpv-upscale-mode"), false, "Failed enable must not persist AI state");
  assert.equal(notifications[0][2], true);
  assert.deepEqual(events, []);

  fail = false;
  await toggle();
  assert.equal(storage.get("l-mpv-upscale-mode"), "ai");
  await toggle();
  assert.equal(storage.get("l-mpv-upscale-mode"), "off");
  storage.set("l-mpv-upscale-mode", "ai");
  storage.set("l-mpv-upscale-slot", "1001");
  storage.set("l-mpv-upscale-selected-model", "other.onnx");
  await toggle();
  assert.equal(storage.get("l-mpv-upscale-mode"), "ai", "Filename wins over recycled slot");
  assert.equal(storage.get("l-mpv-upscale-selected-model"), "test.onnx");
  assert.deepEqual(switches, [1001, 0, 1001]);
  assert.deepEqual(events, Array(3).fill("l-mpv-settings-changed"));
}

verifyFavoriteHotkey().then(() => {
  console.log("PASS favorite toggle, failed activation, successful activation/deactivation and reordered slots");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
