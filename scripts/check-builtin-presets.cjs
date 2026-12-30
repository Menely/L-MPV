const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const calls = new Map();
const storage = new Map();
const heatmapDefaults = { enabled: false, style: 'bars', dataSource: 'audio', palette: 'theme', placement: 'above_controls', height: 34, opacity: .9 };
const moduleCache = new Map();
function resolveLocalPresetFile(fromDir, spec) {
  if (!spec.startsWith('.')) return null;
  const candidateBase = path.resolve(fromDir, spec);
  const candidates = [`${candidateBase}.ts`, path.join(candidateBase, 'index.ts')];
  const presetsDir = path.join(root, 'src', 'presets');
  const utilsPresets = path.join(root, 'src', 'utils', 'presetsUtils.ts');
  for (const file of candidates) {
    if ((file === utilsPresets || file.startsWith(presetsDir + path.sep)) && fs.existsSync(file)) {
      return file;
    }
  }
  return null;
}
function loadPresetModule(file) {
  if (moduleCache.has(file)) return moduleCache.get(file);
  const modExports = {};
  moduleCache.set(file, modExports);
  const source = fs.readFileSync(file, 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(compiled, {
    exports: modExports, console, TextEncoder, TextDecoder,
    require: (spec) => {
      const local = resolveLocalPresetFile(path.dirname(file), spec);
      if (local) return loadPresetModule(local);
      return new Proxy({}, { get: (_, key) => {
        if (key === '__esModule') return false;
        if (key === 'PLAYER_THEMES') return null;
        if (key === 'DEFAULT_HEATMAP_CONFIG') return heatmapDefaults;
        if (key === 'normalizeAmbientSettings') return value => value;
        return (...args) => {
          if (!calls.has(key)) calls.set(key, []);
          calls.get(key).push(args);
          return Promise.resolve();
        };
      }});
    },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    window: { dispatchEvent() {} }, Event: class {}, CustomEvent: class {},
  }, { filename: path.basename(file) });
  return modExports;
}
const { BUILT_IN_PRESETS, applySettingsPreset } = loadPresetModule(path.join(root, 'src/utils/presetsUtils.ts'));
function loadData(file) {
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(root, file)], bundle: true, write: false, platform: 'node', format: 'cjs',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}
const { PLAYER_THEMES } = loadData('src/theme/palettes.ts');
const labels = ['ru', 'en'].map(locale => [
  locale,
  loadData(`src/i18n/locales/${locale}.ts`)[locale].settings.presets.builtinPresets,
]);
(async () => {
  const ids = Array.from(BUILT_IN_PRESETS, p => p.id).sort();
  assert.deepEqual(ids, [
    'builtin_amethyst_velvet', 'builtin_classic_lmpv', 'builtin_crystal_glass',
    'builtin_espresso_lounge', 'builtin_neon_tokyo', 'builtin_night_cinema',
    'builtin_obsidian_telemetry', 'builtin_prismatic_aurora', 'builtin_pure_minimal', 'builtin_solar_sunset',
  ], 'Built-in IDs are persisted in settings');
  for (const [locale, catalog] of labels) {
    assert.deepEqual(Object.keys(catalog).sort(), ids, `${locale}: built-in preset labels match the catalog`);
  }
  const classicPresets = BUILT_IN_PRESETS.filter(p => p.data.playerInterfaceTheme === 'lmpv');
  assert.deepEqual([...new Set(classicPresets.map(p => p.data.controlBarStyle))].sort(), ['capsule', 'docked', 'modern']);
  const heatmapStates = new Set();
  for (const preset of BUILT_IN_PRESETS) {
    calls.clear();
    const data = preset.data;
    await applySettingsPreset(preset);
    assert.equal(typeof data.heatmap?.enabled, 'boolean', `${preset.id}: explicit heatmap preference`);
    assert.equal(calls.get('saveHeatmapConfig')?.at(-1)[0].enabled, data.heatmap.enabled, `${preset.id}: apply heatmap preference`);
    heatmapStates.add(data.heatmap.enabled);
    const isGlass = data.playerInterfaceTheme === 'glass';
    const expectedCalls = [
      ['setPlayerTheme', data.playerInterfaceTheme],
      ['applyAccentColor', data.accentColor],
      ['saveControlBarStyle', isGlass ? data.liquidGlassStyle : data.controlBarStyle, data.playerInterfaceTheme],
      ['saveUiRadius', data.uiRadius],
      ['saveUiSettingsStyle', data.settingsStyle],
      ['saveUiFont', data.uiFont],
      ['saveUiOpacity', data.uiOpacity],
    ];
    if (data.playerTheme) expectedCalls.push(['savePlayerTheme', data.playerTheme]);
    else assert.equal(calls.has('savePlayerTheme'), false, `${preset.id}: preserve the current palette`);
    if (isGlass) expectedCalls.push(['saveGlassTint', data.liquidGlassTint]);
    for (const [method, value, ...otherArgs] of expectedCalls) {
      assert.ok(value !== undefined, `${preset.id}: explicit ${method}`);
      const expectedArgs = [value, ...otherArgs];
      assert.ok(
        calls.get(method)?.some(args => args.length === expectedArgs.length
          && args.every((arg, index) => arg === expectedArgs[index])),
        `${preset.id}: apply ${method}`,
      );
    }
    if (!isGlass || data.playerTheme) assert.ok(Object.hasOwn(PLAYER_THEMES, data.playerTheme));
    if (isGlass) {
      assert.ok(data.liquidGlassTint === 'transparent' || Object.hasOwn(PLAYER_THEMES, data.liquidGlassTint));
    }
    assert.match(data.accentColor, /^#[0-9a-f]{6}$/i, `${preset.id}: valid hex accent`);
  }
  assert.deepEqual(heatmapStates, new Set([true, false]), 'The catalog exercises both heatmap settings');
  console.log('PASS built-in preset IDs, localization, appearance and heatmap preferences');
})().catch(error => { console.error(error); process.exitCode = 1; });
