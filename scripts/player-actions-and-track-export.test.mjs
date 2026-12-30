import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { transformSync } from "esbuild";

function loadModule(path, imports, globals) {
  const { code } = transformSync(readFileSync(path, "utf8"), {
    loader: "ts",
    format: "cjs",
  });
  const module = { exports: {} };
  const requireImport = (id) => {
    assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
    return imports[id];
  };
  new Function("module", "exports", "require", ...Object.keys(globals), code)(
    module, module.exports, requireImport, ...Object.values(globals),
  );
  return module.exports;
}

function trackExportFixture({ target = null, saveNextToVideo = true, delayListener = false } = {}) {
  const effects = [];
  const cleanups = [];
  const state = [];
  const refs = [];
  const timers = new Map();
  const events = [];
  const calls = [];
  const dialogs = [];
  let cursor = 0;
  let refCursor = 0;
  let nextTimer = 0;
  let progressListener;
  let finishListening;
  let finishExtraction;
  let failExtraction;
  let unlistenCount = 0;

  const { useTrackExport } = loadModule("src/player/tracks/useTrackExport.ts", {
    react: {
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (value) => {
          state[slot] = typeof value === "function" ? value(state[slot]) : value;
        }];
      },
      useRef(initial) {
        return refs[refCursor++] ??= { current: initial };
      },
      useCallback: (callback) => callback,
      useEffect(effect) {
        if (!cleanups.length) effects.push(effect);
      },
    },
    "@tauri-apps/api/core": {
      invoke(command, args) {
        calls.push({ command, args });
        if (command === "extract_track") {
          return new Promise((resolve, reject) => {
            finishExtraction = resolve;
            failExtraction = reject;
          });
        }
        assert.equal(command, "cancel_track_extract");
        return Promise.resolve();
      },
    },
    "@tauri-apps/api/event": {
      listen(event, callback) {
        assert.equal(event, "track-extract-progress");
        progressListener = callback;
        const unlisten = () => { unlistenCount++; };
        if (!delayListener) return Promise.resolve(unlisten);
        return new Promise((resolve) => {
          finishListening = () => resolve(unlisten);
        });
      },
    },
    "@tauri-apps/plugin-dialog": {
      async save(options) {
        dialogs.push(options);
        return target;
      },
    },
    "../../i18n": {
      getEffectiveLocale: () => "en",
      getDict: () => ({ osd: { noVideoExtract: "No video", subsExtractErr: "Export failed" } }),
    },
  }, {
    window: {
      setTimeout(callback, delay) {
        assert.equal(delay, 1400);
        timers.set(++nextTimer, callback);
        return nextTimer;
      },
      clearTimeout: (id) => timers.delete(id),
      dispatchEvent: (event) => events.push(event.detail),
    },
    localStorage: { getItem: () => String(saveNextToVideo) },
  });

  return {
    calls, dialogs, events, timers,
    get unlistenCount() { return unlistenCount; },
    render(path, duration, getTracksForMedia) {
      cursor = 0;
      refCursor = 0;
      const result = useTrackExport(path, duration, getTracksForMedia);
      for (const effect of effects.splice(0)) cleanups.push(effect());
      return result;
    },
    sendProgress(trackKey, progress, status = "running") {
      progressListener({ payload: { track_key: trackKey, progress, status } });
    },
    complete(path) { finishExtraction(path); },
    reject(error) { failExtraction(error); },
    unmount() { for (const cleanup of cleanups) cleanup(); },
    resolveListener() { finishListening(); },
  };
}

test("track export uses the current track list and preserves the native arguments and progress", async () => {
  const fixture = trackExportFixture();
  const path = "D:\\Media\\Clip.mkv";
  const clicked = { id: 8, type: "audio", title: "Old", codec: "aac" };
  const current = { ...clicked, title: "English: stereo", codec: "flac", ff_index: 42 };
  const render = () => fixture.render(path, 42, (requestedPath) => {
    assert.equal(requestedPath, path);
    return [
      { id: 1, type: "audio", external: true },
      { id: 2, type: "audio" },
      current,
    ];
  });
  const pending = render().handleDownloadTrack(clicked);
  assert.deepEqual(fixture.calls, [{
    command: "extract_track",
    args: {
      videoPath: path, trackType: "audio", trackIndex: 1, ffIndex: 42,
      externalFilename: null, targetPath: "D:/Media/English_ stereo.flac",
      trackKey: "audio-8", durationSec: 42,
    },
  }]);
  assert.equal(render().isAudioDownloading, true);
  fixture.sendProgress("audio-8", 65);
  fixture.sendProgress("audio-8", 20);
  assert.equal(render().trackDownloadState.progress, 65);
  fixture.sendProgress("audio-8", 100, "completed");
  fixture.complete("D:/Media/English_ stereo.flac");
  await pending;
  assert.equal(render().trackDownloadState.status, "completed");
  assert.equal(render().isAudioDownloading, false);
  assert.deepEqual(fixture.events, ["Audio track saved: English_ stereo.flac"]);
  assert.equal(fixture.timers.size, 1);
  [...fixture.timers.values()][0]();
  assert.equal(render().trackDownloadState, null);
  fixture.unmount();
  assert.equal(fixture.unlistenCount, 1);
});

test("cancelled save dialogs and extraction jobs keep their original UI and IPC behavior", async () => {
  const track = { id: 3, type: "sub", title: "", codec: "ass", lang: "en" };
  const path = "https://example.test/clip.mkv";
  const dismissed = trackExportFixture();
  await dismissed.render(path, 0, () => [track]).handleDownloadTrack(track);
  assert.equal(dismissed.dialogs[0].defaultPath, "Subtitles_EN.ass");
  assert.deepEqual(dismissed.calls, []);
  assert.deepEqual(dismissed.events, []);

  const running = trackExportFixture({ target: "D:/Tracks/sub.ass" });
  const render = () => running.render(path, 0, () => [track]);
  const pending = render().handleDownloadTrack(track);
  await Promise.resolve();
  assert.equal(running.calls[0].args.targetPath, "D:/Tracks/sub.ass");
  assert.equal(running.calls[0].args.durationSec, null);
  assert.equal(render().isSubDownloading, true);
  await render().handleCancelDownloadTrack("sub-3");
  assert.deepEqual(running.calls[1], {
    command: "cancel_track_extract", args: { trackKey: "sub-3" },
  });
  running.sendProgress("sub-3", 75);
  running.reject(new Error("job cancelled"));
  await pending;
  assert.equal(render().trackDownloadState, null);
  assert.deepEqual(running.events, []);
});

test("track progress listener unregisters even if registration finishes after unmount", async () => {
  const fixture = trackExportFixture({ delayListener: true });
  fixture.render(undefined, undefined, () => []);
  fixture.unmount();
  fixture.sendProgress("sub-3", 100, "completed");
  assert.equal(fixture.timers.size, 0);
  fixture.resolveListener();
  await Promise.resolve();
  assert.equal(fixture.unlistenCount, 1);
});

test("player actions route mouse coordinates, read current playback state and keep capture variants", async () => {
  const calls = [];
  const notifications = [];
  const captures = [];
  const windowCalls = [];
  const { usePlayerActions } = loadModule("src/player/actions/usePlayerActions.ts", {
    react: { useRef: (current) => ({ current }), useCallback: (callback) => callback },
    "@tauri-apps/api/core": { invoke: async (...args) => { calls.push(args); } },
    "@tauri-apps/api/window": {},
    "@tauri-apps/plugin-dialog": {},
    "../../components/player/AudioVisualizer": {},
    "../../components/player/controls/SpeedPopover": {},
    "../../i18n": { getDict: () => ({}), getEffectiveLocale: () => "en" },
    "../../utils/ambientPreviewQueue": {},
    "../../utils/ambientSettingsUtils": {},
    "../../utils/seekUtils": {
      getSavedSeekStepSeconds: () => 10,
      triggerSeekIndicator: (...args) => notifications.push(args),
    },
    "../../utils/volumeFeedback": { triggerVolumeFeedback: (...args) => notifications.push(args) },
    "./capture": { capturePlayerFrame: async (operation, subtitles) => captures.push([operation, subtitles]) },
    "./upscale": {},
  }, {});

  const latestRef = {
    current: { hasMedia: false, prolongControlsIfActive() {} },
  };
  const { executeAction, handleOpenFile } = usePlayerActions({
    latestRef,
    toggleOverlay: (overlay) => windowCalls.push(overlay),
    toggleContextMenu: (coords) => windowCalls.push(coords),
  });
  await executeAction("togglePause");
  latestRef.current = {
    hasMedia: true,
    mediaInfo: { volume: 149 },
    prolongControlsIfActive() {},
    togglePause: async () => calls.push(["pause"]),
    seekBy: async (seconds) => calls.push(["seek", seconds]),
    setVolume: (volume) => calls.push(["volume", volume]),
  };
  await executeAction("togglePause");
  await executeAction("seekBack");
  await executeAction("volumeUp");
  await executeAction("detailedMediaInfo");
  await executeAction("openContextMenu", { x: 25, y: 30 });
  await executeAction("screenshotsGallery");
  await executeAction("copyFrame");
  await executeAction("copyFrameWithSubs");
  await executeAction("screenshot");
  await executeAction("screenshotWithSubs");
  await handleOpenFile("D:/Media/Clip.mkv");

  assert.deepEqual(calls, [
    ["pause"], ["seek", -10], ["volume", 150],
    ["toggle_mediainfo_window", { path: null }],
    ["open_file", { path: "D:/Media/Clip.mkv" }],
  ]);
  assert.deepEqual(notifications, [["left", 10], [150, 149]]);
  assert.deepEqual(windowCalls, [{ x: 25, y: 30 }, "screenshotsGallery"]);
  assert.deepEqual(captures, [["copy", false], ["copy", true], ["save", false], ["save", true]]);
});
