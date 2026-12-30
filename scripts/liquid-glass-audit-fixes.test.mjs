import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const rootDir = process.cwd();
const nodeRequire = createRequire(import.meta.url);

function createTsLoader(externalMocks = {}) {
  const cache = new Map();

  function resolveLocal(fromDir, spec) {
    const base = path.resolve(fromDir, spec);
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    throw new Error(`Cannot resolve ${spec} from ${fromDir}`);
  }

  function load(relOrAbsPath) {
    const fullPath = path.isAbsolute(relOrAbsPath)
      ? relOrAbsPath
      : path.resolve(rootDir, relOrAbsPath);
    if (cache.has(fullPath)) {
      return cache.get(fullPath).exports;
    }

    const source = fs.readFileSync(fullPath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });

    const mod = { exports: {} };
    cache.set(fullPath, mod);

    const req = (spec) => {
      if (Object.prototype.hasOwnProperty.call(externalMocks, spec)) {
        return externalMocks[spec];
      }
      if (spec.startsWith(".")) {
        return load(resolveLocal(path.dirname(fullPath), spec));
      }
      return nodeRequire(spec);
    };

    new Function("exports", "require", "module", outputText)(
      mod.exports,
      req,
      mod,
    );
    return mod.exports;
  }

  return { load };
}

function installBrowserGlobals() {
  const storage = new Map();
  const dispatchedEvents = [];
  const listeners = new Map();
  const rootAttributes = new Map();
  const rootStyles = new Map();

  const rootElement = {
    classList: {
      toggle() {},
      add() {},
      remove() {},
      contains: () => false,
    },
    setAttribute(key, val) {
      rootAttributes.set(key, String(val));
    },
    getAttribute(key) {
      return rootAttributes.has(key) ? rootAttributes.get(key) : null;
    },
    hasAttribute(key) {
      return rootAttributes.has(key);
    },
    removeAttribute(key) {
      rootAttributes.delete(key);
    },
    style: {
      setProperty(key, val) {
        rootStyles.set(key, String(val));
      },
      removeProperty(key) {
        rootStyles.delete(key);
      },
      getPropertyValue(key) {
        return rootStyles.get(key) ?? "";
      },
    },
  };

  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };

  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.Event = class Event {
    constructor(type) {
      this.type = type;
    }
  };

  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      dispatchedEvents.push({ type: evt.type, detail: evt.detail });
      const set = listeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) {
          fn(evt);
        }
      }
      return true;
    },
  };

  globalThis.document = {
    documentElement: rootElement,
    body: {
      querySelectorAll: () => [],
      querySelector: () => null,
      classList: { contains: () => false },
    },
    querySelector: () => null,
  };

  globalThis.getComputedStyle = () => ({
    display: "block",
    visibility: "visible",
    opacity: "1",
    borderTopLeftRadius: "16px",
    getPropertyValue: (key) => rootStyles.get(key) ?? "",
  });

  return { storage, dispatchedEvents, rootAttributes, rootStyles, rootElement };
}

test("24-slot constant stays synchronized across TypeScript, Lua, and GLSL", () => {
  const tsTypes = fs.readFileSync(
    path.join(rootDir, "src/theme/liquidGlass/types.ts"),
    "utf8",
  );
  const luaGlass = fs.readFileSync(
    path.join(rootDir, "src-tauri/src/liquid_glass/glass.lua"),
    "utf8",
  );
  const glslShader = fs.readFileSync(
    path.join(rootDir, "src-tauri/src/liquid_glass/floating_glass.glsl"),
    "utf8",
  );

  const tsMatch = tsTypes.match(/export const LIQUID_GLASS_MAX_SLOTS = (\d+);/);
  const luaMatch = luaGlass.match(/local MAX_SLOTS = (\d+)/);
  const glslSlots = [
    ...new Set([...glslShader.matchAll(/mzg_(\d+)w/g)].map((m) => Number(m[1]))),
  ].sort((a, b) => a - b);

  assert.ok(tsMatch && luaMatch, "MAX_SLOTS declarations must exist");
  const tsSlots = Number(tsMatch[1]);
  const luaSlots = Number(luaMatch[1]);
  assert.equal(tsSlots, 24);
  assert.equal(luaSlots, tsSlots);
  assert.equal(glslSlots.length, tsSlots);
  assert.equal(glslSlots[0], 0);
  assert.equal(glslSlots[glslSlots.length - 1], tsSlots - 1);
});

test("P0 #1: media switch forces fresh bounds with unchanged geometry and drops stale replies", async () => {
  installBrowserGlobals();
  const calls = [];
  const pendingResolvers = [];

  const { load } = createTsLoader({
    "@tauri-apps/api/core": { invoke: async () => null },
  });
  const { createLiquidGlassTransport } = load("src/theme/liquidGlass/transport.ts");
  const { createLiquidGlassSyncController } = load(
    "src/theme/liquidGlass/syncController.ts",
  );

  const transport = createLiquidGlassTransport((_cmd, args) => {
    calls.push(args.options);
    return new Promise((resolve, reject) => {
      pendingResolvers.push({ options: args.options, resolve, reject });
    });
  });

  let latestStatus = "pending";
  let latestBounds = null;
  const controller = createLiquidGlassSyncController({
    transport,
    scheduleTimer: () => 1,
    clearTimer: () => {},
    onStatusChange: (s) => {
      latestStatus = s;
    },
    onBoundsChange: (b) => {
      latestBounds = b;
    },
    onRetryWake: () => {},
  });

  const staticGeometry = {
    active: true,
    blur: 90,
    refraction: 5,
    dispersion: 5,
    viewportW: 1280,
    viewportH: 720,
    dpr: 1,
    surfaces: [{ x: 0.1, y: 0.85, w: 0.8, h: 0.1, r: 16, a: 1, f: 1 }],
    topBlur: null,
    tint: { r: 0, g: 0, b: 0, a: 0 },
  };

  controller.updateMediaSession("video-A.mkv", true);
  controller.pushSnapshot(staticGeometry);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceBounds, true);
  const epochA = calls[0].mediaEpoch;

  // Resolve video A with 21:9 letterbox bars
  pendingResolvers.shift().resolve({
    ready: true,
    supported: true,
    shaderActive: true,
    videoBounds: [0, 0.125, 1, 0.875],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(latestStatus, "true");
  assert.deepEqual(latestBounds, [0, 0.125, 1, 0.875]);

  // Duplicate push with identical geometry must still be deduplicated
  controller.pushSnapshot(staticGeometry);
  assert.equal(calls.length, 1);

  // Switch to video B with identical DOM geometry: stale bounds clear immediately and a new forced request is sent
  const changedToB = controller.updateMediaSession("video-B.mkv", false);
  assert.equal(changedToB, true);
  assert.equal(latestStatus, "pending");
  assert.equal(latestBounds, null);

  controller.pushSnapshot(staticGeometry);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].forceBounds, true);
  assert.ok(calls[1].mediaEpoch > epochA);

  // Simulate rapid switch to video C before B's IPC returns: late reply from B must be ignored!
  const bPending = pendingResolvers.shift();
  controller.updateMediaSession("video-C.mkv", true);
  controller.pushSnapshot(staticGeometry);

  bPending.resolve({
    ready: true,
    supported: true,
    shaderActive: true,
    videoBounds: [0.2, 0, 0.8, 1],
  });
  await new Promise((r) => setImmediate(r));
  // Video C's request kicks off after B's promise settles; B's 4:3 bounds must NOT leak into C
  assert.notDeepEqual(latestBounds, [0.2, 0, 0.8, 1]);

  const cPending = pendingResolvers.shift();
  assert.ok(cPending.options.mediaEpoch > calls[1].mediaEpoch);
  cPending.resolve({
    ready: true,
    supported: true,
    shaderActive: true,
    videoBounds: [0, 0, 1, 1],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(latestStatus, "true");
  assert.deepEqual(latestBounds, [0, 0, 1, 1]);

  controller.updateMediaSession("video-D.mkv", false);
  controller.pushSnapshot(staticGeometry);
  pendingResolvers.shift().resolve({
    ready: true,
    shaderActive: true,
    videoBounds: [0, 0, 1, 1],
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(latestBounds, null, "Old video output must not activate glass while the new video is loading");
  controller.updateMediaSession("video-D.mkv", true);
  controller.pushSnapshot(staticGeometry);
  const readyRequest = pendingResolvers.shift();
  assert.equal(readyRequest.options.forceBounds, true);
  readyRequest.resolve({
    ready: true,
    shaderActive: true,
    videoBounds: [0, 0.1, 1, 0.9],
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(latestBounds, [0, 0.1, 1, 0.9]);
  controller.dispose();
});

test("disk hydration registers a custom font even when its CSS family was already applied", async () => {
  const { rootStyles } = installBrowserGlobals();
  const registeredFamilies = [];
  document.fonts = { add: (font) => registeredFamilies.push(font.family) };
  const previousFontFace = globalThis.FontFace;
  globalThis.FontFace = class {
    constructor(family) {
      this.family = family;
    }
    async load() {
      return this;
    }
  };
  let fontLoads = 0;
  const { load } = createTsLoader({
    "@tauri-apps/api/core": {
      invoke: async (cmd) => {
        if (cmd === "get_ui_settings") return { ui_font: "custom:Demo.ttf" };
        if (cmd === "load_font_data") {
          fontLoads += 1;
          return "AAAA";
        }
        return null;
      },
    },
  });
  try {
    const settings = load("src/theme/settingsSync.ts");
    settings.applyAllVisualSettings();
    await settings.hydrateUiSettingsFromDisk();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(rootStyles.get("--active-font"), /LMPV_Custom_Demo/);
    assert.deepEqual(registeredFamilies, ["LMPV_Custom_Demo"]);
    settings.applyAllVisualSettings();
    assert.equal(fontLoads, 1);
  } finally {
    globalThis.FontFace = previousFontFace;
  }
});

test("P0 #2 & #3: recovers from IPC error, caps ready/error retries, preserves forceBounds, and rejects missing bounds", async () => {
  installBrowserGlobals();
  const { load } = createTsLoader({
    "@tauri-apps/api/core": { invoke: async () => null },
  });
  const {
    ERROR_RETRY_LIMIT,
    READY_RETRY_LIMIT,
  } = load("src/theme/liquidGlass/types.ts");
  const { createLiquidGlassTransport } = load("src/theme/liquidGlass/transport.ts");
  const { createLiquidGlassSyncController } = load(
    "src/theme/liquidGlass/syncController.ts",
  );

  const snapshot = {
    active: true,
    blur: 90,
    viewportW: 1280,
    viewportH: 720,
    surfaces: [],
  };

  // 1. Single transient IPC error transitions out of "pending" to "false" and recovers on retry
  {
    let attempt = 0;
    let status = "pending";
    const timers = [];
    const transport = createLiquidGlassTransport(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("transient IPC failure");
      return {
        ready: true,
        supported: true,
        shaderActive: true,
        videoBounds: [0, 0, 1, 1],
      };
    });
    const ctrl = createLiquidGlassSyncController({
      transport,
      scheduleTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: () => {},
      onStatusChange: (s) => {
        status = s;
      },
      onBoundsChange: () => {},
      onRetryWake: () => ctrl.pushSnapshot(snapshot),
    });

    ctrl.pushSnapshot(snapshot);
    await new Promise((r) => setImmediate(r));
    assert.equal(attempt, 1);
    assert.equal(status, "false", "Must exit pending to readable CSS fallback on error");
    assert.equal(timers.length, 1);
    ctrl.pushSnapshot({ ...snapshot, blur: 60 });
    await new Promise((r) => setImmediate(r));
    assert.equal(attempt, 1, "Geometry updates must respect the retry delay");

    timers.shift().fn();
    await new Promise((r) => setImmediate(r));
    assert.equal(attempt, 2);
    assert.equal(status, "true", "Must recover and activate Glass after transient error");
    ctrl.dispose();
  }

  // 2. Permanent ready:false is bounded by READY_RETRY_LIMIT and exits to CSS fallback
  {
    let calls = 0;
    let status = "pending";
    const timers = [];
    const transport = createLiquidGlassTransport(async () => {
      calls += 1;
      return { ready: false, supported: false };
    });
    const ctrl = createLiquidGlassSyncController({
      transport,
      scheduleTimer: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimer: () => {},
      onStatusChange: (s) => {
        status = s;
      },
      onBoundsChange: () => {},
      onRetryWake: () => ctrl.pushSnapshot(snapshot),
    });

    ctrl.pushSnapshot(snapshot);
    for (let i = 0; i < READY_RETRY_LIMIT + 15; i += 1) {
      await new Promise((r) => setImmediate(r));
      ctrl.pushSnapshot({ ...snapshot, blur: i });
      const next = timers.shift();
      if (next) next();
    }
    assert.equal(calls, READY_RETRY_LIMIT + 1);
    assert.equal(status, "false");
    ctrl.dispose();
  }

  // 3. Permanent IPC errors are bounded by ERROR_RETRY_LIMIT
  {
    let calls = 0;
    const timers = [];
    const transport = createLiquidGlassTransport(async () => {
      calls += 1;
      throw new Error("permanent failure");
    });
    const ctrl = createLiquidGlassSyncController({
      transport,
      scheduleTimer: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimer: () => {},
      onStatusChange: () => {},
      onBoundsChange: () => {},
      onRetryWake: () => ctrl.pushSnapshot(snapshot),
    });

    ctrl.pushSnapshot(snapshot);
    for (let i = 0; i < ERROR_RETRY_LIMIT + 10; i += 1) {
      await new Promise((r) => setImmediate(r));
      ctrl.pushSnapshot({ ...snapshot, blur: i });
      const next = timers.shift();
      if (next) next();
    }
    assert.equal(calls, ERROR_RETRY_LIMIT + 1);
    ctrl.updateMediaSession("next.mkv", false);
    ctrl.updateMediaSession("next.mkv", true);
    ctrl.pushSnapshot(snapshot);
    assert.equal(calls, ERROR_RETRY_LIMIT + 2, "New media must reset the retry budget");
    ctrl.dispose();
  }

  // 4. Coalescing pending requests preserves forceBounds:true within the same mediaEpoch,
  //    and supported:true with videoBounds:null stays in CSS fallback (P0 #3 / Bonus #1)
  {
    const sent = [];
    let releaseFirst;
    const transport = createLiquidGlassTransport((_cmd, args) => {
      sent.push(args.options);
      if (sent.length === 1) {
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve({
        ready: true,
        supported: true,
        shaderActive: true,
        videoBounds: null,
      });
    });

    let secondResult = null;
    transport.send({ ...snapshot, mediaEpoch: 3 });
    transport.send({ ...snapshot, mediaEpoch: 3, forceBounds: true });
    transport.send(
      { ...snapshot, blur: 70, mediaEpoch: 3 },
      {
        onResult: (res) => {
          secondResult = res;
        },
      },
    );

    releaseFirst({ ready: true, supported: false });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.equal(sent.length, 2);
    assert.equal(sent[1].blur, 70);
    assert.equal(sent[1].forceBounds, true, "Coalesced payload must keep forceBounds");
    assert.ok(secondResult);

    let status = "true";
    const ctrl = createLiquidGlassSyncController({
      transport: createLiquidGlassTransport(async () => ({
        ready: true,
        supported: true,
        shaderActive: true,
        videoBounds: null,
      })),
      scheduleTimer: () => 1,
      clearTimer: () => {},
      onStatusChange: (s) => {
        status = s;
      },
      onBoundsChange: () => {},
      onRetryWake: () => {},
    });
    ctrl.pushSnapshot(snapshot);
    await new Promise((r) => setImmediate(r));
    assert.equal(
      status,
      "false",
      "Missing video bounds must not activate transparent GLSL mode",
    );
    ctrl.dispose();
  }

  // 5. A -> B -> A in-flight revert race: reverting to S1 while S2 is in flight must not be dropped
  {
    const sent = [];
    const resolvers = [];
    const transport = createLiquidGlassTransport((_cmd, args) => {
      sent.push(args.options);
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });
    const ctrl = createLiquidGlassSyncController({
      transport,
      scheduleTimer: () => 1,
      clearTimer: () => {},
      onStatusChange: () => {},
      onBoundsChange: () => {},
      onRetryWake: () => {},
    });
    const s1 = { ...snapshot, blur: 80 };
    const s2 = { ...snapshot, blur: 40 };

    ctrl.pushSnapshot(s1); // S1 in flight
    ctrl.pushSnapshot(s2); // S2 queued in pending
    resolvers.shift()({
      ready: true,
      supported: true,
      shaderActive: true,
      videoBounds: [0, 0, 1, 1],
    });
    await new Promise((r) => setImmediate(r));
    // Now S2 is in flight in mpv; reverting back to S1 must still enqueue S1!
    ctrl.pushSnapshot(s1);
    resolvers.shift()({
      ready: true,
      supported: true,
      shaderActive: true,
      videoBounds: [0, 0, 1, 1],
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.length, 3, "Revert to S1 while S2 is in flight must be sent");
    assert.equal(sent[2].blur, 80);
    resolvers.shift()({
      ready: true,
      supported: true,
      shaderActive: true,
      videoBounds: [0, 0, 1, 1],
    });
    await new Promise((r) => setImmediate(r));
    ctrl.dispose();
  }
});

function installSurfaceFixture() {
  installBrowserGlobals();
  const defaultRect = { left: 20, top: 20, right: 220, bottom: 80, width: 200, height: 60 };

  class FakeElement {
    constructor(attrs = {}, children = [], rect = defaultRect) {
      this.children = children;
      this.parentElement = null;
      this.attrs = new Map(
        Object.entries(attrs).filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      );
      this.offsetWidth = 200;
      this.rect = rect;
      for (const child of children) child.parentElement = this;
    }
    get dataset() {
      return {
        lgRoot: this.getAttribute("data-lg-root"),
        lgSurface: this.getAttribute("data-lg-surface"),
      };
    }
    setAttribute(key, value) { this.attrs.set(key, String(value)); }
    getAttribute(key) { return this.attrs.get(key) ?? null; }
    hasAttribute(key) { return this.attrs.has(key); }
    removeAttribute(key) { this.attrs.delete(key); }
    getBoundingClientRect() { return this.rect; }
    matches(selector) {
      const match = selector.match(/^\[([\w-]+)(?:="([^"]+)")?\]$/);
      assert.ok(match, `Expected a semantic attribute selector, got ${selector}`);
      return match[2] === undefined ? this.hasAttribute(match[1]) : this.getAttribute(match[1]) === match[2];
    }
    closest(selector) {
      if (this.matches(selector)) return this;
      return this.parentElement?.closest(selector) ?? null;
    }
    contains(node) {
      return this === node || this.children.some((child) => child.contains(node));
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.matches(selector) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  globalThis.HTMLElement = FakeElement;
  const { load } = createTsLoader();
  const { glassSurface } = load("src/theme/liquidGlass/surfaceRoles.ts");
  return {
    node: (...args) => new FakeElement(...args),
    surface: (role, children, rect) => new FakeElement(glassSurface(role), children, rect),
    ...load("src/theme/liquidGlass/surfaceCollector.ts"),
  };
}

test("class-free surfaces keep slot priority, clipping and fallback beyond 24 slots", () => {
  const { node, surface, collectGlassSurfaces, syncAssignedSlotAttributes } = installSurfaceFixture();

  const settingsCards = Array.from({ length: 4 }, () => surface("settings-modal"));
  const settingsModal = node({}, settingsCards);
  const mediaSections = Array.from({ length: 11 }, () => surface("media-info-section"));
  const mediaClip = { left: 25, top: 30, right: 220, bottom: 80, width: 195, height: 50 };
  const mediaOverlay = node({}, [
    surface("media-info"),
    surface("media-info"),
    surface("media-info"),
    node({ "data-lg-clip": true }, mediaSections, mediaClip),
  ]);
  const contextGroups = [surface("context-menu"), surface("context-menu")];
  const contextMenu = node({}, contextGroups);
  const nestedIslands = Array.from({ length: 5 }, () => surface("bar-button"));
  const capsuleRow = surface("bar-capsule", nestedIslands);
  const timelineIsland = surface("bar-timeline");
  const timeIsland = surface("bar-time");
  const wrapper = node(
    { "data-lg-anchor": "controls-wrapper" },
    [node({ "data-lg-anchor": "controls-layout" }, [timeIsland, timelineIsland, capsuleRow])],
  );
  // Put controls first in the DOM to exercise shader priority instead of document order.
  const appRoot = node({ "data-lg-root": "media" }, [wrapper, contextMenu, mediaOverlay, settingsModal]);

  const tracked = new Set();
  const collected = collectGlassSurfaces(appRoot);
  assert.equal(collected.surfaces.length, 24);
  assert.equal(collected.targets.length, 24);
  assert.deepEqual(collected.targets.slice(0, 4).map(({ el }) => el), settingsCards);
  assert.equal(collected.targets[7].clipRect, mediaClip);
  assert.ok(collected.surfaces[7].h < collected.surfaces[6].h);
  assert.deepEqual(collected.targets.slice(20, 23).map(({ el }) => el), [timelineIsland, timeIsland, capsuleRow]);
  assert.equal(collected.surfaces[23].f, 2);
  assert.equal(collected.targets[23].nested, true);

  syncAssignedSlotAttributes(tracked, collected.targets, true);
  assert.equal(tracked.size, 24);

  // All high-priority modals and context menu groups must hold slots
  for (const card of settingsCards) {
    assert.equal(card.getAttribute("data-lg-slot"), "true");
  }
  for (const grp of contextGroups) {
    assert.equal(grp.getAttribute("data-lg-slot"), "true");
  }
  // Main Capsule shells (4+14+2+3 = 23) + 1st nested island = 24; remaining 4 nested islands stay unslotted (CSS fallback!)
  assert.equal(capsuleRow.getAttribute("data-lg-slot"), "true");
  assert.equal(nestedIslands[0].getAttribute("data-lg-slot"), "true");
  for (let i = 1; i < nestedIslands.length; i += 1) {
    assert.equal(
      nestedIslands[i].getAttribute("data-lg-slot"),
      null,
      `Overflow island #${i} must keep CSS fallback instead of turning transparent`,
    );
  }

  // Closing MediaInfo frees 14 slots: all remaining nested islands immediately receive GLSL slots
  appRoot.children = [settingsModal, contextMenu, wrapper];
  const afterClose = collectGlassSurfaces(appRoot);
  syncAssignedSlotAttributes(tracked, afterClose.targets, true);
  for (const island of nestedIslands) {
    assert.equal(island.getAttribute("data-lg-slot"), "true");
  }
  for (const sec of mediaSections) {
    assert.equal(sec.getAttribute("data-lg-slot"), null);
  }

  // Fallback / shader unconfirmed clears all slot attributes
  syncAssignedSlotAttributes(tracked, afterClose.targets, false);
  assert.equal(tracked.size, 0);
  for (const island of nestedIslands) {
    assert.equal(island.getAttribute("data-lg-slot"), null);
  }
});

test("classic floating and attached bars keep their shader profiles independently of CSS classes", () => {
  for (const [role, docked] of [["bar-floating", false], ["bar-docked", true]]) {
    const { node, surface, collectGlassSurfaces, collectTopBlur } = installSurfaceFixture();
    const bar = surface(role);
    const clock = surface("bar-clock-classic");
    const topBar = node({ "data-lg-anchor": "top-bar" });
    const wrapper = node({ "data-lg-anchor": "controls-wrapper" }, [clock, bar]);
    const app = node({ "data-lg-root": "media" }, [topBar, wrapper, surface("media-info-section")]);

    const { surfaces, targets } = collectGlassSurfaces(app);
    assert.deepEqual(targets.map(({ el }) => el), [bar, clock]);
    assert.deepEqual(surfaces.map(({ f }) => f), [0, 0]);
    assert.equal(surfaces[0].dockedBottom ?? false, docked);
    assert.ok(collectTopBlur(app));
    app.setAttribute("data-lg-root", "idle");
    assert.equal(collectTopBlur(app), null);
  }
});

test("P2 #8, #9, #10: palette validation, deduplicated events, selective visual apply, and independent preset layouts", async () => {
  const { storage, dispatchedEvents, rootStyles } = installBrowserGlobals();
  let invokeCount = 0;

  const { load } = createTsLoader({
    "@tauri-apps/api/core": {
      invoke: async (cmd) => {
        invokeCount += 1;
        if (cmd === "get_windows_accent_color") return "#3399ff";
        return null;
      },
    },
    "@tauri-apps/plugin-dialog": { open: async () => null, save: async () => null },
  });

  const colors = load("src/theme/colors.ts");
  const prefs = load("src/theme/liquidGlass/preferences.ts");
  const tokens = load("src/theme/tokens.ts");
  const barStyle = load("src/theme/controlBarStyle.ts");
  const settingsSync = load("src/theme/settingsSync.ts");
  const presets = load("src/utils/presetsUtils.ts");

  // Wire the global settings listener just like `src/main.tsx`
  window.addEventListener("l-mpv-settings-changed", () => {
    if (!settingsSync.isApplyingSettingsHydration()) {
      settingsSync.applyAllVisualSettings();
    }
  });

  // 1. P2 #10: prototype property names never throw and normalize to safe defaults
  for (const badId of ["constructor", "toString", "__proto__", "valueOf", "unknown"]) {
    assert.doesNotThrow(() => colors.savePlayerTheme(badId));
    assert.equal(colors.getSavedPlayerTheme(), "graphite");
    assert.doesNotThrow(() => prefs.saveGlassTint(badId));
    assert.equal(prefs.getGlassTint(), "transparent");
    assert.deepEqual(prefs.getGlassTintShaderParams(badId), {
      r: 0,
      g: 0,
      b: 0,
      a: 0,
      fallbackRgb: "20, 22, 28",
    });

    storage.set(colors.PLAYER_THEME_STORAGE_KEY, badId);
    assert.equal(colors.getSavedPlayerTheme(), "graphite");
    storage.set("l-mpv-liquid-glass-tint", badId);
    assert.equal(prefs.getGlassTint(), "transparent");
  }
  assert.equal(prefs.saveGlassTint("transparent"), "transparent");
  assert.equal(prefs.saveGlassTint("sapphire"), "sapphire");

  // 2. P2 #8: single semantic palette notification + no palette/scale/font recompute on Glass slider drag
  settingsSync.applyAllVisualSettings();
  tokens.saveUiFont("outfit");
  tokens.saveUiScale("large", 1.3);

  dispatchedEvents.length = 0;
  colors.savePlayerTheme("nord");
  const paletteEvents = dispatchedEvents.filter(
    (e) => e.type === "l-mpv-player-theme-changed",
  );
  const legacyThemeEvents = dispatchedEvents.filter(
    (e) => e.type === "l-mpv-theme-changed",
  );
  assert.equal(
    paletteEvents.length,
    1,
    "savePlayerTheme must emit l-mpv-player-theme-changed exactly once even with main.tsx listener active",
  );
  assert.equal(legacyThemeEvents.length, 1);

  // Enable Windows accent mode once, then drag Glass blur/refraction/dispersion sliders:
  // must NOT re-emit palette/accent events or re-invoke get_windows_accent_color!
  storage.set("l-mpv-accent-color", "windows");
  settingsSync.applyAllVisualSettings();
  await new Promise((r) => setImmediate(r));
  const invokesBeforeSliders = invokeCount;
  const fontBeforeSliders = rootStyles.get("--active-font");
  const scaleBeforeSliders = rootStyles.get("--ui-scale");

  dispatchedEvents.length = 0;
  prefs.saveGlassBlur(65);
  prefs.saveGlassRefraction(7);
  prefs.saveGlassDispersion(3);

  assert.equal(
    dispatchedEvents.filter((e) => e.type === "l-mpv-player-theme-changed").length,
    0,
    "Changing Glass optics must not recompute or emit palette events",
  );
  assert.equal(
    dispatchedEvents.filter((e) => e.type === "l-mpv-accent-changed").length,
    0,
    "Changing Glass optics must not recompute accent colors",
  );
  assert.equal(invokeCount, invokesBeforeSliders);
  assert.equal(rootStyles.get("--active-font"), fontBeforeSliders);
  assert.equal(rootStyles.get("--ui-scale"), scaleBeforeSliders);

  // Changing UI opacity must update opacity tokens without re-running full OKLCH palette apply
  dispatchedEvents.length = 0;
  tokens.saveUiOpacity(0.65);
  assert.equal(
    dispatchedEvents.filter((e) => e.type === "l-mpv-player-theme-changed").length,
    0,
    "Changing UI opacity must not re-run applyPlayerTheme",
  );

  // 3. P2 #9: Export with L-MPV in Modern & Glass in Capsule -> import -> apply restores BOTH independently
  colors.savePlayerTheme("nord");
  prefs.setPlayerTheme("glass");
  barStyle.saveControlBarStyle("modern", "lmpv");
  barStyle.saveControlBarStyle("capsule", "glass");

  const captured = await presets.captureCurrentSettings("Dual Layout");
  assert.equal(captured.data.lmpvControlBarStyle, "modern");
  assert.equal(captured.data.liquidGlassStyle, "capsule");

  const [imported] = presets.parseImportedPresets(JSON.stringify(captured));
  assert.equal(imported.data.lmpvControlBarStyle, "modern");
  assert.equal(imported.data.liquidGlassStyle, "capsule");

  // Mutate both layouts to docked, then apply imported preset
  barStyle.saveControlBarStyle("docked", "lmpv");
  barStyle.saveControlBarStyle("docked", "glass");
  dispatchedEvents.length = 0;
  await presets.applySettingsPreset(imported);

  assert.equal(barStyle.getSavedControlBarStyle("lmpv"), "modern");
  assert.equal(barStyle.getSavedControlBarStyle("glass"), "capsule");
  assert.equal(
    dispatchedEvents.filter((e) => e.type === "l-mpv-settings-changed").length,
    1,
    "Applying a preset must emit a single coalesced l-mpv-settings-changed event",
  );
  assert.equal(
    dispatchedEvents.some(
      (e) =>
        e.type === "l-mpv-player-theme-changed" &&
        (e.detail === "glass" || e.detail === "lmpv"),
    ),
    false,
    "Preset apply must never emit interface mode as a palette ID",
  );

  const afterApply = await presets.captureCurrentSettings("Check Match");
  assert.equal(
    presets.isSettingsMatchingPreset(afterApply.data, imported.data),
    true,
  );

  // Legacy Glass-only preset without lmpvControlBarStyle must NOT overwrite L-MPV's saved layout
  const [legacyGlass] = presets.parseImportedPresets(
    JSON.stringify({
      name: "Legacy Glass",
      data: {
        ...imported.data,
        lmpvControlBarStyle: undefined,
        liquidGlassStyle: "docked",
        controlBarStyle: "docked",
      },
    }),
  );
  delete legacyGlass.data.lmpvControlBarStyle;
  await presets.applySettingsPreset(legacyGlass);
  assert.equal(barStyle.getSavedControlBarStyle("glass"), "docked");
  assert.equal(
    barStyle.getSavedControlBarStyle("lmpv"),
    "modern",
    "Legacy Glass preset must not clobber L-MPV layout",
  );

  // Built-in `builtin_crystal_glass` must NOT clobber user's L-MPV palette ("nord")
  colors.savePlayerTheme("nord");
  const crystal = presets.BUILT_IN_PRESETS.find(
    (p) => p.id === "builtin_crystal_glass",
  );
  assert.ok(crystal);
  await presets.applySettingsPreset(crystal);
  assert.equal(colors.getSavedPlayerTheme(), "nord");

  // Imported preset with prototype-pollution IDs normalizes safely
  const [sanitized] = presets.parseImportedPresets(
    JSON.stringify({
      name: "Sanitized",
      data: {
        playerTheme: "constructor",
        liquidGlassTint: "__proto__",
        lmpvControlBarStyle: "floating",
      },
    }),
  );
  assert.equal(sanitized.data.playerTheme, "graphite");
  assert.equal(sanitized.data.liquidGlassTint, undefined);
  assert.equal(sanitized.data.lmpvControlBarStyle, "modern");
});
