import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const rootDir = process.cwd();

function loadColorMath() {
  const source = fs.readFileSync(path.join(rootDir, "src/theme/colorMath.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const mod = { exports: {} };
  new Function("exports", "require", "module", outputText)(mod.exports, () => {
    throw new Error("Unexpected import inside colorMath.ts");
  }, mod);
  return mod.exports;
}

test("buildThemeRoles memoizes frozen role palettes safely across cache eviction", () => {
  const { buildThemeRoles } = loadColorMath();
  const first = buildThemeRoles("#2d2c28", "45, 44, 40", "#d8c9b7");
  const second = buildThemeRoles("#2d2c28", "45, 44, 40", "#d8c9b7");
  assert.equal(first, second);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.backgrounds), true);
  assert.equal(Object.isFrozen(first.levels), true);
  assert.throws(() => {
    first.levels.push("#000000");
  }, TypeError);

  for (let i = 0; i < 80; i += 1) {
    const hex = `#${i.toString(16).padStart(2, "0")}80c0`;
    buildThemeRoles("#2d2c28", "45, 44, 40", hex);
  }
  const recomputed = buildThemeRoles("#2d2c28", "45, 44, 40", "#d8c9b7");
  assert.deepEqual(recomputed, first);
});

test("readableColor returns identical cached contrast-corrected colors", () => {
  const { readableColor } = loadColorMath();
  const backgrounds = ["#25323d", "#2d3b47", "#364552"];
  const a = readableColor("#d8c9b7", backgrounds, 4.5);
  const b = readableColor("#d8c9b7", backgrounds, 4.5);
  assert.equal(a, b);
  assert.match(a, /^#[\da-f]{6}$/);
});

test("hydration skips redundant applyAllVisualSettings and spurious auto-sync writes", () => {
  const settingsSync = fs.readFileSync(
    path.join(rootDir, "src/theme/settingsSync.ts"),
    "utf8",
  );
  const mainTsx = fs.readFileSync(path.join(rootDir, "src/main.tsx"), "utf8");
  const appTsx = fs.readFileSync(path.join(rootDir, "src/App.tsx"), "utf8");
  const preloadTs = fs.readFileSync(
    path.join(rootDir, "src/components/settings/lib/settingsModulePreload.ts"),
    "utf8",
  );

  assert.match(settingsSync, /export function isApplyingSettingsHydration\(/);
  assert.match(settingsSync, /if \(isApplyingHydration \|\| isApplyingVisualSettings\) return;/);
  assert.doesNotMatch(settingsSync, /"l-mpv-accent-color-changed",/);
  assert.doesNotMatch(settingsSync, /\} else \{\s*applyAccentColor\(savedAccent\);\s*\}/);

  assert.match(mainTsx, /if \(!isApplyingSettingsHydration\(\)\) \{\s*applyAllVisualSettings\(\);\s*\}/);
  assert.match(mainTsx, /if \(!isMediaInfoWindow\) \{\s*void preloadStartupWindowMode\(\);\s*\}/);
  assert.doesNotMatch(appTsx, /\} else \{\s*applyAccentColor\(savedAccent\);\s*\}/);
  assert.match(appTsx, /\{!hasMedia && !startupPending && <EmptyScreen/);
  assert.match(preloadTs, /hasMedia \? 600 : 1100/);
});

test("flushUiSettingsNow writes only when local changes are pending and setters notify", () => {
  const settingsSync = fs.readFileSync(
    path.join(rootDir, "src/theme/settingsSync.ts"),
    "utf8",
  );
  const colorScheme = fs.readFileSync(
    path.join(rootDir, "src/components/settings/components/ColorSchemeSection.tsx"),
    "utf8",
  );
  const playlistDrawer = fs.readFileSync(
    path.join(rootDir, "src/components/player/PlaylistDrawer.tsx"),
    "utf8",
  );

  assert.match(
    settingsSync,
    /const hasPendingLocalChanges =\s*syncDebounceTimer !== null \|\|\s*pendingDiskSnapshot !== null \|\|\s*hasUiSyncPending\(\);/,
  );
  assert.match(
    colorScheme,
    /saveCustomColors\(nextColors\);\s*window\.dispatchEvent\(new Event\("l-mpv-settings-changed"\)\);/,
  );
  assert.match(
    playlistDrawer,
    /localStorage\.setItem\(PLAYLIST_WIDTH_STORAGE_KEY, DEFAULT_PLAYLIST_WIDTH\.toString\(\)\);\s*window\.dispatchEvent\(new Event\("l-mpv-settings-changed"\)\);/,
  );
});

test("getStartupRetryDelayMs probes fast first and backs off to 100ms", () => {
  const source = fs.readFileSync(
    path.join(rootDir, "src/hooks/useStartupReveal.ts"),
    "utf8",
  );
  const match = source.match(
    /const STARTUP_FAST_RETRY_MS = (\d+);\s*const STARTUP_FAST_RETRY_LIMIT = (\d+);\s*const STARTUP_SLOW_RETRY_MS = (\d+);/,
  );
  assert.ok(match, "Retry constants must exist in useStartupReveal.ts");
  assert.equal(Number(match[1]), 25);
  assert.equal(Number(match[2]), 12);
  assert.equal(Number(match[3]), 100);
  assert.match(source, /return attempt < STARTUP_FAST_RETRY_LIMIT \? STARTUP_FAST_RETRY_MS : STARTUP_SLOW_RETRY_MS;/);
  assert.match(source, /setStartupPending\(false\);\s*void revealWindow\(\);/);
});
