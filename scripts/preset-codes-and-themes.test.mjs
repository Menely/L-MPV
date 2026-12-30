import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function installBrowserEnvironment() {
  const storage = new Map();
  const rootStyles = new Map();
  const rootAttrs = new Map();
  const dispatchedEvents = [];
  const listeners = new Map();

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const rootElement = {
    style: {
      setProperty(k, v) {
        rootStyles.set(k, String(v));
      },
      getPropertyValue(k) {
        return rootStyles.get(k) ?? "";
      },
      removeProperty(k) {
        rootStyles.delete(k);
      },
    },
    setAttribute(k, v) {
      rootAttrs.set(k, String(v));
    },
    getAttribute(k) {
      return rootAttrs.has(k) ? rootAttrs.get(k) : null;
    },
    hasAttribute(k) {
      return rootAttrs.has(k);
    },
    removeAttribute(k) {
      rootAttrs.delete(k);
    },
    classList: {
      toggle() {},
      add() {},
      remove() {},
      contains() {
        return false;
      },
    },
  };

  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    setTimeout,
    clearTimeout,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      dispatchedEvents.push(evt);
      const set = listeners.get(evt.type);
      if (set) {
        for (const fn of Array.from(set)) fn(evt);
      }
      return true;
    },
    matchMedia() {
      return {
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      };
    },
  };

  let clipboardText = "";
  const nav = {
    language: "ru-RU",
    clipboard: {
      async writeText(text) {
        clipboardText = String(text);
      },
      async readText() {
        return clipboardText;
      },
    },
  };

  globalThis.Event = FakeEvent;
  globalThis.CustomEvent = FakeEvent;
  globalThis.window = win;
  globalThis.document = {
    documentElement: rootElement,
    body: rootElement,
  };
  Object.defineProperty(globalThis, "navigator", {
    value: nav,
    configurable: true,
    writable: true,
  });
  globalThis.getComputedStyle = () => ({
    getPropertyValue(k) {
      return rootStyles.get(k) ?? "";
    },
  });
  globalThis.localStorage = {
    getItem(k) {
      return storage.has(k) ? storage.get(k) : null;
    },
    setItem(k, v) {
      storage.set(k, String(v));
    },
    removeItem(k) {
      storage.delete(k);
    },
    clear() {
      storage.clear();
    },
  };

  return {
    storage,
    rootStyles,
    rootAttrs,
    dispatchedEvents,
    getClipboardText: () => clipboardText,
  };
}

function createTsLoader(mocks = {}) {
  const cache = new Map();

  function resolveTsPath(fromDir, spec) {
    if (!spec.startsWith(".")) return null;
    const base = path.resolve(fromDir, spec);
    const candidates = [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    throw new Error(`Cannot resolve ${spec} from ${fromDir}`);
  }

  function load(relOrAbsPath) {
    const absPath = path.isAbsolute(relOrAbsPath)
      ? relOrAbsPath
      : path.join(ROOT_DIR, relOrAbsPath);
    if (cache.has(absPath)) return cache.get(absPath).exports;

    const source = fs.readFileSync(absPath, "utf8");
    const transpiled = ts.transpileModule(source, {
      fileName: absPath,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;

    const mod = { exports: {} };
    cache.set(absPath, mod);
    const dirname = path.dirname(absPath);

    const localRequire = (spec) => {
      if (Object.prototype.hasOwnProperty.call(mocks, spec)) {
        return mocks[spec];
      }
      if (spec.endsWith(".css")) return {};
      const resolved = resolveTsPath(dirname, spec);
      if (resolved) return load(resolved);
      throw new Error(`Unmocked external module: ${spec}`);
    };

    const runner = new Function("exports", "require", "module", "__filename", "__dirname", transpiled);
    runner(mod.exports, localRequire, mod, absPath, dirname);
    return mod.exports;
  }

  return { load };
}

function createRuntime(savedAmbientRef = { current: { mode: "off", blur_radius: 35 } }) {
  const env = installBrowserEnvironment();
  const { load } = createTsLoader({
    react: {
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    "@tauri-apps/api/core": {
      invoke: async (cmd, args) => {
        if (cmd === "get_windows_accent_color") return "#2563eb";
        if (cmd === "get_ambient_settings") return savedAmbientRef.current;
        if (cmd === "set_ambient_settings") {
          savedAmbientRef.current = args.settings;
          return null;
        }
        if (cmd === "load_font_data") throw new Error("font missing on target PC");
        return null;
      },
    },
    "@tauri-apps/plugin-dialog": { open: async () => null, save: async () => null },
  });

  const settingsSync = load("src/theme/settingsSync.ts");
  window.addEventListener("l-mpv-settings-changed", () => {
    if (!settingsSync.isApplyingSettingsHydration()) {
      settingsSync.applyAllVisualSettings();
    }
  });

  return {
    ...env,
    savedAmbientRef,
    load,
    colors: load("src/theme/colors.ts"),
    prefs: load("src/theme/liquidGlass/preferences.ts"),
    tokens: load("src/theme/tokens.ts"),
    barStyle: load("src/theme/controlBarStyle.ts"),
    events: load("src/theme/events.ts"),
    settingsSync,
    presets: load("src/utils/presetsUtils.ts"),
  };
}

test("preset domain is cleanly separated into dedicated modules re-exported by presetsUtils", () => {
  for (const rel of [
    "src/presets/types.ts",
    "src/presets/builtInPresets.ts",
    "src/presets/captureAndMatch.ts",
    "src/presets/applyPreset.ts",
    "src/presets/presetStorage.ts",
    "src/presets/presetImportExport.ts",
    "src/presets/presetShareCode.ts",
    "src/presets/index.ts",
    "src/components/settings/sections/presets/PresetBadges.tsx",
    "src/components/settings/sections/presets/PresetCard.tsx",
    "src/components/settings/sections/presets/PresetShareCodeBox.tsx",
    "src/components/settings/sections/presets/PresetDeleteDialog.tsx",
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, rel)), true, `Missing module: ${rel}`);
  }
});

test("all 10 built-in presets round-trip through compact LMPV1 share codes and apply in both themes", async () => {
  const rt = createRuntime();
  const { presets, colors, prefs, barStyle, rootAttrs, rootStyles } = rt;

  // Seed user L-MPV palette to verify palette-less Glass codes (Crystal Glass) never clobber it
  colors.savePlayerTheme("nord");

  for (const builtin of presets.BUILT_IN_PRESETS) {
    const code = presets.encodePresetShareCode(builtin);
    assert.ok(code.startsWith("LMPV1-"), `${builtin.id}: code must start with LMPV1-`);
    assert.ok(code.length < 480, `${builtin.id}: code should remain compact (got ${code.length})`);

    // Also test extracting code when pasted inside a chat sentence with backticks
    const wrappedMessage = `Попробуй этот пресет:\n\`${code}\`\nОчень удобно!`;
    assert.equal(presets.isPresetShareCode(wrappedMessage), true);
    const decoded = presets.decodePresetShareCode(wrappedMessage);

    assert.equal(decoded.name, builtin.name);
    assert.equal(decoded.isBuiltIn, false);
    assert.equal(
      presets.isSettingsMatchingPreset(decoded.data, builtin.data),
      true,
      `${builtin.id}: decoded share code data must match original preset`,
    );

    if (builtin.id === "builtin_crystal_glass") {
      assert.equal(decoded.data.playerTheme, undefined, "Crystal Glass code must keep playerTheme unset");
      colors.savePlayerTheme("nord");
    }

    await presets.applySettingsPreset(decoded);
    const snapshot = await presets.captureCurrentSettings("Verify");
    assert.equal(
      presets.isSettingsMatchingPreset(snapshot.data, builtin.data),
      true,
      `${builtin.id}: live player state after applying decoded share code must match original preset`,
    );

    if (builtin.data.playerInterfaceTheme === "glass") {
      assert.equal(prefs.getPlayerTheme(), "glass");
      assert.equal(rootAttrs.get("data-interface-theme"), "glass");
      assert.ok((rootStyles.get("--glass-tint-rgb") || "").length > 0);
      assert.equal(barStyle.getSavedControlBarStyle("glass"), builtin.data.liquidGlassStyle);
      if (builtin.id === "builtin_crystal_glass") {
        assert.equal(colors.getSavedPlayerTheme(), "nord");
      }
    } else {
      assert.equal(prefs.getPlayerTheme(), "lmpv");
      assert.equal(rootAttrs.has("data-interface-theme"), false);
      assert.equal(rootStyles.has("--glass-tint-rgb"), false);
      assert.equal(colors.getSavedPlayerTheme(), builtin.data.playerTheme);
      assert.equal(barStyle.getSavedControlBarStyle("lmpv"), builtin.data.controlBarStyle);
    }
  }
});

test("custom user presets with dual layouts, granular animations, custom radius/scale/hotkeys round-trip via share codes and clipboard", async () => {
  const rt = createRuntime();
  const { presets, barStyle, prefs, colors, tokens, getClipboardText } = rt;

  const customPreset = {
    id: "preset_custom_test",
    name: "Ночной Киберпанк ✨",
    description: "Авторский стиль для OLED и Liquid Glass",
    createdAt: 1700000123456,
    isBuiltIn: false,
    data: {
      playerInterfaceTheme: "glass",
      playerTheme: "emerald",
      lmpvControlBarStyle: "docked",
      liquidGlassStyle: "modern",
      controlBarStyle: "modern",
      liquidGlassBlur: 64,
      liquidGlassRefraction: 8,
      liquidGlassDispersion: 6,
      liquidGlassTint: "emerald",
      settingsStyle: "sidebar",
      language: "ru",
      uiFont: "custom:CyberFont.ttf",
      timePosition: "titlebar",
      timeFormat: "elapsed_remaining",
      accentColor: "#ff4d94",
      glowIntensity: "intense",
      uiOpacity: 0.77,
      uiRadius: { level: "custom", value: 19 },
      uiScale: { mode: "custom", value: 1.2 },
      animationsEnabled: true,
      tabAnimationStyle: "gooey",
      animationPreferences: {
        tabStyle: "gooey",
        surfaceStyle: "fade",
        hoverRail: true,
        iconMorph: false,
        rollingDigits: true,
        volumeRibbon: false,
        seekRuler: true,
        timelinePulse: false,
        screenshotFlight: true,
        hudToast: true,
        liquidProgress: false,
        dataCharts: true,
      },
      showTrackNames: false,
      visibleButtons: {
        repeat: true,
        shuffle: true,
        alwaysOnTop: false,
        info: true,
        mediaInfo: true,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: false,
        speed: true,
        seekButtons: false,
      },
      utilityButtonCards: [
        ["speed", "skipOpening", "alwaysOnTop", "info", "mediaInfo"],
        ["visualizer", "playlist", "screenshot"],
        ["fullscreen"],
      ],
      customColors: ["#FF4D94", "#00F5D4"],
      ambient: { mode: "blur", blur_radius: 95 },
      visualizer: {
        enabled: true,
        placement: "inside_timeline",
        mode: "bars",
        theme: "plasma",
        height: 30,
      },
      heatmap: {
        enabled: true,
        style: "area",
        dataSource: "audio",
        palette: "cyberpunk",
        placement: "above_controls",
        height: 28,
        opacity: 0.9,
      },
      saveTracksToVideoDir: false,
      hotloadEnabled: true,
      skipOpeningSeconds: 75,
      seekStepSeconds: 15,
      customHotkeys: {
        togglePause: ["Space", "KeyK", "MouseLeft"],
      },
    },
  };

  // Pre-seed a stale custom font family to verify switching custom fonts clears stale family
  localStorage.setItem("l-mpv-ui-font", "custom:OldFont.ttf");
  localStorage.setItem("l-mpv-ui-font-family", "Old Family Name");

  const copied = await presets.copyPresetShareCode(customPreset);
  assert.equal(getClipboardText(), copied);

  // parseImportedPresets also accepts share codes directly
  const [viaImportParser] = presets.parseImportedPresets(copied);
  assert.equal(viaImportParser.name, "Ночной Киберпанк ✨");
  assert.equal(viaImportParser.description, "Авторский стиль для OLED и Liquid Glass");
  assert.equal(presets.isSettingsMatchingPreset(viaImportParser.data, customPreset.data), true);

  await presets.applySettingsPreset(viaImportParser);

  assert.equal(prefs.getPlayerTheme(), "glass");
  assert.equal(colors.getSavedPlayerTheme(), "emerald");
  assert.equal(barStyle.getSavedControlBarStyle("lmpv"), "docked");
  assert.equal(barStyle.getSavedControlBarStyle("glass"), "modern");
  assert.deepEqual(tokens.getSavedUiRadius(), { level: "custom", value: 19 });
  assert.deepEqual(tokens.getSavedUiScale(), { mode: "custom", value: 1.2 });
  assert.equal(tokens.getSavedUiFont(), "custom:CyberFont.ttf");
  assert.equal(
    localStorage.getItem("l-mpv-ui-font-family"),
    null,
    "Switching to a different custom font via preset must clear stale custom family cache",
  );

  const afterApply = await presets.captureCurrentSettings("After Custom Code");
  assert.equal(presets.isSettingsMatchingPreset(afterApply.data, customPreset.data), true);
});

test("legacy pre-Glass and early-Glass presets apply cleanly across both themes without cross-theme clobbering", async () => {
  const rt = createRuntime();
  const { presets, prefs, colors, barStyle, events, dispatchedEvents, rootAttrs } = rt;

  // Start in Liquid Glass with capsule layout and abyss tint
  prefs.setPlayerTheme("glass");
  prefs.saveGlassTint("abyss");
  barStyle.saveControlBarStyle("capsule", "glass");
  barStyle.saveControlBarStyle("docked", "lmpv");

  // Seed custom visible buttons to confirm legacy presets without visibleButtons do not wipe them
  localStorage.setItem(
    "l-mpv-visible-buttons",
    JSON.stringify({ repeat: true, shuffle: false, info: true }),
  );

  // 1. Apply an old pre-Liquid-Glass L-MPV preset (no playerInterfaceTheme, floating bar, sapphire palette)
  const [legacyLmpv] = presets.parseImportedPresets(
    JSON.stringify({
      name: "Old v2.6 Sapphire",
      data: {
        playerTheme: "sapphire",
        controlBarStyle: "floating",
        accentColor: "windows",
        glowIntensity: "soft",
        uiOpacity: 0.91,
      },
    }),
  );

  let sawActiveBatchDuringEvent = false;
  window.addEventListener("l-mpv-settings-changed", () => {
    if (events.isSettingsBatchActive()) sawActiveBatchDuringEvent = true;
  });

  dispatchedEvents.length = 0;
  await presets.applySettingsPreset(legacyLmpv);

  assert.equal(sawActiveBatchDuringEvent, false);
  assert.equal(
    dispatchedEvents.filter((e) => e.type === "l-mpv-settings-changed").length,
    1,
    "Windows accent resolution must happen before synchronous settings batch",
  );
  assert.equal(prefs.getPlayerTheme(), "lmpv", "Pre-Glass L-MPV preset must activate L-MPV mode");
  assert.equal(rootAttrs.has("data-interface-theme"), false);
  assert.equal(colors.getSavedPlayerTheme(), "sapphire");
  assert.equal(barStyle.getSavedControlBarStyle("lmpv"), "modern");
  assert.equal(
    barStyle.getSavedControlBarStyle("glass"),
    "capsule",
    "Pre-Glass L-MPV preset must NOT overwrite user's Liquid Glass bar layout",
  );
  assert.equal(prefs.getGlassTint(), "abyss", "Pre-Glass L-MPV preset must NOT overwrite Glass tint");

  const afterLegacyLmpv = await presets.captureCurrentSettings("Check Legacy L-MPV");
  assert.equal(presets.isSettingsMatchingPreset(afterLegacyLmpv.data, legacyLmpv.data), true);
  assert.deepEqual(
    JSON.parse(localStorage.getItem("l-mpv-visible-buttons") || "{}"),
    { repeat: true, shuffle: false, info: true },
    "Legacy preset without visibleButtons must preserve user's existing button visibility",
  );

  // 2. Apply an early Liquid Glass preset where playerTheme was "glass" and playerInterfaceTheme was absent
  const [earlyGlass] = presets.parseImportedPresets(
    JSON.stringify({
      name: "Early Glass Build",
      data: {
        playerTheme: "glass",
        liquidGlassTint: "transparent",
        controlBarStyle: "docked",
        accentColor: "#38bdf8",
        glowIntensity: "medium",
      },
    }),
  );

  await presets.applySettingsPreset(earlyGlass);
  assert.equal(prefs.getPlayerTheme(), "glass");
  assert.equal(rootAttrs.get("data-interface-theme"), "glass");
  assert.equal(prefs.getGlassTint(), "transparent");
  assert.equal(barStyle.getSavedControlBarStyle("glass"), "docked");
  assert.equal(
    colors.getSavedPlayerTheme(),
    "sapphire",
    "Early Glass preset must preserve user's L-MPV palette",
  );
  assert.equal(
    barStyle.getSavedControlBarStyle("lmpv"),
    "modern",
    "Early Glass preset must preserve user's L-MPV bar layout",
  );
});

test("share code decoder rejects empty, non-code, unsupported-version, oversized, and CRC-tampered inputs", () => {
  const rt = createRuntime();
  const { presets } = rt;

  assert.throws(
    () => presets.decodePresetShareCode("   "),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "empty",
  );

  assert.throws(
    () => presets.decodePresetShareCode("hello world without code"),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "not_a_code",
  );

  assert.throws(
    () => presets.decodePresetShareCode("LMPV9-abcdef123456"),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "unsupported_version",
  );

  assert.throws(
    () => presets.decodePresetShareCode("LMPV1-" + "A".repeat(40_000)),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "too_large",
  );

  const valid = presets.encodePresetShareCode(presets.BUILT_IN_PRESETS[0]);
  const lastChar = valid.at(-1);
  const tampered = valid.slice(0, -1) + (lastChar === "A" ? "B" : "A");
  assert.throws(
    () => presets.decodePresetShareCode(tampered),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "corrupted",
  );

  const truncated = valid.slice(0, 14);
  assert.throws(
    () => presets.decodePresetShareCode(truncated),
    (err) => err instanceof presets.PresetShareCodeError && err.reason === "corrupted",
  );
});

test("audit regressions: partial visibleButtons, missing ambient blur_radius, quoted JSON codes, prototype keys, and persistActiveId", async () => {
  const rt = createRuntime();
  const { presets } = rt;

  // 1. Partial visibleButtons must NOT coerce omitted keys to true
  const partialPreset = {
    id: "preset_partial",
    name: "Partial Buttons",
    createdAt: 1,
    isBuiltIn: false,
    data: {
      accentColor: "#38bdf8",
      glowIntensity: "soft",
      uiOpacity: 0.9,
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: { repeat: true },
      ambient: { mode: "blur" },
      visualizer: { enabled: false, placement: "off", mode: "waveform", theme: "accent", height: 22 },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
    },
  };
  const partialCode = presets.encodePresetShareCode(partialPreset);
  const decodedPartial = presets.decodePresetShareCode(partialCode);
  assert.deepEqual(decodedPartial.data.visibleButtons, { repeat: true });
  assert.equal(decodedPartial.data.ambient.mode, "blur");
  assert.equal(Number.isFinite(decodedPartial.data.ambient.blur_radius), true);

  // 2. Quoted JSON share code parses via parseImportedPresets
  const [fromQuotedJson] = presets.parseImportedPresets(JSON.stringify(partialCode));
  assert.equal(fromQuotedJson.name, "Partial Buttons");
  assert.deepEqual(fromQuotedJson.data.visibleButtons, { repeat: true });

  // 3. persistActiveId: false applies without writing a transient ID
  presets.saveActivePresetId("builtin_classic_lmpv");
  await presets.applySettingsPreset(decodedPartial, { persistActiveId: false });
  assert.equal(presets.getSavedActivePresetId(), null);

  // 4. Prototype property names in crafted packet must be ignored cleanly
  const packetPayload = JSON.stringify({
    n: "Crafted",
    ac: "#ff0000",
    gl: "toString",
    rd: "constructor",
    ls: "__proto__",
    op: 90,
    vx: { repeat: true, constructor: true, prototype: true },
  });
  const jsonBytes = new TextEncoder().encode(packetPayload);
  let crc = 0xffffffff;
  for (let i = 0; i < jsonBytes.length; i++) {
    crc ^= jsonBytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 1) !== 0 ? (0xedb88320 ^ (crc >>> 1)) >>> 0 : crc >>> 1;
    }
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const pkt = new Uint8Array(5 + jsonBytes.length);
  pkt[0] = 1;
  pkt[1] = (crc >>> 24) & 0xff;
  pkt[2] = (crc >>> 16) & 0xff;
  pkt[3] = (crc >>> 8) & 0xff;
  pkt[4] = crc & 0xff;
  pkt.set(jsonBytes, 5);
  const b64url = Buffer.from(pkt).toString("base64url");
  const crafted = presets.decodePresetShareCode(`LMPV1-${b64url}`);
  assert.equal(crafted.data.glowIntensity, "medium");
  assert.equal(crafted.data.uiRadius, undefined);
  assert.equal(crafted.data.lmpvControlBarStyle, undefined);
  assert.deepEqual(crafted.data.visibleButtons, { repeat: true });
});
