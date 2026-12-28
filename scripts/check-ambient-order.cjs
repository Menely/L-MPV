const assert = require('node:assert/strict');
const { test } = require('node:test');
const esbuild = require('esbuild');
const ts = require('typescript');
const { findHookOptions, findNode, readTsx } = require('./test-support/source-ast.cjs');

const code = esbuild.buildSync({
  stdin: { contents: [
    'export * from "./src/components/settings/lib/useSettingsAmbient";',
    'export * from "./src/components/settings/lib/useSettingsUpdates";',
    'export * from "./src/utils/ambientPreviewQueue";',
  ].join('\n'), resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs',
  external: ['react', '@tauri-apps/api/core'],
}).outputFiles[0].text;
const tick = () => new Promise(resolve => setImmediate(resolve));
const settings = radius => ({ mode: 'blur', blur_radius: radius });

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(invoke) {
  let current;
  let nextId = 0;
  const timers = new Map(), frames = new Map();
  const window = new EventTarget();
  const react = {
    useRef(initial) { return current.slot(() => ({ current: initial })); },
    useState(initial) {
      const state = current.slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [state.value, value => { state.value = value; }];
    },
    useCallback(callback) { return current.slot(() => callback); },
    useEffect(effect, deps) {
      const slot = current.slot(() => ({}));
      if (slot.deps?.every((dep, i) => Object.is(dep, deps[i]))) return;
      current.effects.push(() => {
        slot.cleanup?.();
        slot.cleanup = effect();
        slot.deps = deps;
      });
    },
  };
  const mod = { exports: {} };
  const bindings = {
    module: mod, exports: mod.exports,
    require: name => name === 'react' ? react : { invoke },
    window, console: { error() {}, warn() {} },
    setTimeout(fn, delay) { timers.set(++nextId, { fn, delay }); return nextId; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  new Function(...Object.keys(bindings), code)(...Object.values(bindings));
  return {
    ...mod.exports, window, timers, frames,
    mount(hook, options) {
      let cursor;
      const slots = [];
      const scope = {
        effects: [],
        slot(initial) {
          if (cursor === slots.length) slots.push(initial());
          return slots[cursor++];
        },
      };
      return {
        render(next = options) {
          options = next;
          cursor = 0;
          current = scope;
          const value = hook(options);
          current = undefined;
          for (const effect of scope.effects.splice(0)) effect();
          return value;
        },
        unmount() { for (const slot of slots) slot.cleanup?.(); },
      };
    },
    runTimers(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    runFrames() {
      for (const [id, fn] of [...frames]) {
        frames.delete(id);
        fn();
      }
    },
  };
}

test('Both settings layouts call the shared hooks', () => {
  for (const file of ['src/components/modals/SettingsModal.tsx', 'src/components/settings/SettingsPanel.tsx']) {
    const source = readTsx(file);
    assert.ok(findNode(source, node =>
      ts.isCallExpression(node) && node.expression.getText(source) === 'useSettingsAmbient'), file);
    assert.ok(findHookOptions(source, 'useSettingsUpdates', ['isPresent', 'appVersion', 'messages', 'onShowUpdate']), file);
  }
});

test('Ambient writes retain submission order across layouts and presets', async () => {
  const blocked = deferred(), calls = [];
  let active = 0, peak = 0;
  const f = fixture(async (command, args) => {
    active++;
    peak = Math.max(peak, active);
    calls.push([command, args.settings.blur_radius]);
    if (args.settings.blur_radius === 10) await blocked.promise;
    active--;
  });
  const modal = f.mount(f.useSettingsAmbient), sidebar = f.mount(f.useSettingsAmbient);
  const first = modal.render().updateAmbient(settings(10), true);
  await tick();
  const second = sidebar.render().updateAmbient(settings(20), true);
  const preset = f.saveAmbientSettings(settings(30));
  modal.unmount();
  blocked.resolve();
  await Promise.all([first, second, preset]);
  assert.deepEqual(calls, [
    ['set_ambient_settings', 10], ['set_ambient_settings', 20], ['set_ambient_settings', 30],
  ]);
  assert.equal(peak, 1);
});

test('Ambient sends the latest preview and saves the draft when the layout unmounts', async () => {
  const blocked = deferred(), calls = [];
  const f = fixture(async (command, args) => {
    const radius = args.settings.blur_radius;
    calls.push([command, radius]);
    if (radius === 20) await blocked.promise;
  });
  const view = f.mount(f.useSettingsAmbient);
  const { updateAmbient } = view.render();
  await updateAmbient(settings(10));
  await updateAmbient(settings(20));
  assert.equal(f.frames.size, 1);
  f.runFrames();
  await tick();
  const pending = f.applyAmbientPreview(settings(30));
  await updateAmbient(settings(40));
  view.unmount();
  blocked.resolve();
  await pending;
  await tick();
  assert.deepEqual(calls, [['apply_ambient_preview', 20], ['set_ambient_settings', 40]]);
  assert.equal(f.frames.size + f.timers.size, 0);
});

test('An external Ambient change cancels a stale save retry', async () => {
  const calls = [];
  const f = fixture(async (command, args) => {
    calls.push([command, args.settings.blur_radius]);
    if (calls.length === 1) throw Error('expected write error');
  });
  const view = f.mount(f.useSettingsAmbient);
  await view.render().updateAmbient(settings(10), true);
  assert.equal(f.timers.size, 1);
  f.runTimers(1000);
  await tick();
  assert.equal(calls.length, 2);
  const failingView = fixture(async () => { throw Error('expected write error'); });
  const failed = failingView.mount(failingView.useSettingsAmbient);
  await failed.render().updateAmbient(settings(10), true);
  assert.equal(failingView.timers.size, 1);
  failingView.window.dispatchEvent(new CustomEvent('l-mpv-ambient-changed', { detail: settings(20) }));
  assert.equal(failed.render().ambientSettings.blur_radius, 20);
  assert.equal(failingView.timers.size, 0);
  failed.unmount();
});

test('Ambient snapshots and asynchronous refreshes preserve newer edits', async () => {
  const old = deferred();
  const calls = [];
  const f = fixture((command, args) => {
    calls.push([command, args?.settings.blur_radius]);
    return command === 'get_ambient_settings' ? old.promise : Promise.resolve();
  });
  const view = f.mount(f.useSettingsAmbient);
  const { applyAmbientSnapshot, updateAmbient } = view.render();
  f.window.dispatchEvent(new Event('l-mpv-ambient-changed'));
  await updateAmbient(settings(40), true);
  applyAmbientSnapshot(settings(10));
  old.resolve(settings(20));
  await tick();
  assert.equal(view.render().ambientSettings.blur_radius, 40);

  await updateAmbient(settings(30));
  f.window.dispatchEvent(new Event('l-mpv-ambient-changed'));
  f.runTimers(400);
  await tick();
  assert.deepEqual(calls, [
    ['get_ambient_settings', undefined], ['set_ambient_settings', 40], ['set_ambient_settings', 30],
  ]);
  assert.equal(view.render().ambientSettings.blur_radius, 30);
});

const messages = {
  updateFound: version => `found ${version}`,
  upToDate: 'up to date', checkFailed: 'check failed',
  fallbackReleaseNotes: version => `release ${version}`,
};

test('Update checks share one pending request and reuse its version information', async () => {
  const response = deferred(), shown = [];
  let calls = 0;
  const f = fixture(command => {
    assert.equal(command, 'check_for_updates');
    calls++;
    return response.promise;
  });
  const view = f.mount(f.useSettingsUpdates, {
    isPresent: true, appVersion: '2.8.6', messages, onShowUpdate: info => shown.push(info),
  });
  const entry = view.render();
  const checking = entry.handleCheckForUpdates();
  await entry.handleCheckForUpdates();
  await entry.handleShowVersionInfo();
  assert.equal(calls, 1);
  assert.equal(view.render().isCheckingUpdate, true);
  const latest = { has_update: true, latest_version: 'v2.9.0' };
  response.resolve(latest);
  await checking;
  assert.equal(view.render().updateStatus, 'found 2.9.0');
  await view.render().handleShowVersionInfo();
  assert.deepEqual(shown, [latest, latest]);
  assert.equal(calls, 1);
});

test('Update responses from a closed layout are ignored and offline fallback is available', async () => {
  const response = deferred(), shown = [];
  let calls = 0;
  const f = fixture(() => ++calls === 1 ? response.promise : Promise.reject(Error('offline')));
  const options = { isPresent: true, appVersion: '2.8.6', messages, onShowUpdate: info => shown.push(info) };
  const view = f.mount(f.useSettingsUpdates, options);
  const checking = view.render().handleCheckForUpdates();
  view.render({ ...options, isPresent: false });
  view.render(options);
  await view.render().handleCheckForUpdates();
  response.resolve({ has_update: true, latest_version: 'v2.9.0' });
  await checking;
  assert.equal(view.render().updateStatus, 'check failed');
  assert.deepEqual(shown, []);
  f.runTimers(4000);
  assert.equal(view.render().updateStatus, null);
  await view.render().handleShowVersionInfo();
  assert.equal(shown[0].release_notes, 'release 2.8.6');
  assert.equal(shown[0].latest_version, 'v2.8.6');
});
