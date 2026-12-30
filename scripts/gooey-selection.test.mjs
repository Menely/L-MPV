import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const rootDir = process.cwd();

function loadTs(relPath, mocks = {}) {
  const fullPath = path.resolve(rootDir, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const mod = { exports: {} };
  const req = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
    throw new Error(`Unexpected import: ${spec}`);
  };
  new Function("exports", "require", "module", outputText)(mod.exports, req, mod);
  return mod.exports;
}

function makeSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("tab animation preference validates values, updates DOM attribute, and notifies listeners", () => {
  const store = new Map();
  const attrs = new Map();
  const events = [];

  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.document = {
    documentElement: {
      classList: { toggle() {}, contains: () => false },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
    },
  };
  globalThis.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.window = {
    dispatchEvent: (e) => {
      events.push({ type: e.type, detail: e.detail });
      return true;
    },
    matchMedia: () => ({ matches: false }),
  };

  let batchNotifications = 0;
  const eventsMock = {
    dispatchSettingsChanged: () => {
      batchNotifications += 1;
    },
  };
  const prefsMod = loadTs("src/utils/animationPreferences.ts", {
    "../theme/events": eventsMock,
  });
  const anim = loadTs("src/utils/animationUtils.ts", {
    "../theme/events": eventsMock,
    "./animationPreferences": prefsMod,
  });

  assert.equal(anim.getTabAnimationStyle(), "slide");
  assert.equal(anim.normalizeTabAnimationStyle("off"), "off");
  assert.equal(anim.normalizeTabAnimationStyle("gooey"), "gooey");
  assert.equal(anim.normalizeTabAnimationStyle("rubber"), "rubber");
  assert.equal(anim.isTabAnimationStyle("off"), true);
  assert.equal(anim.isTabAnimationStyle("rubber"), true);
  assert.equal(anim.isTabAnimationStyle("constructor"), false);
  assert.equal(anim.normalizeTabAnimationStyle("constructor"), "slide");
  assert.equal(anim.normalizeTabAnimationStyle(null), "slide");

  anim.setTabAnimationStyle("gooey");
  assert.equal(anim.getTabAnimationStyle(), "gooey");
  assert.equal(attrs.get("data-tab-animation"), "gooey");
  assert.equal(
    events.some((e) => e.type === anim.TAB_ANIMATION_STYLE_CHANGED_EVENT && e.detail === "gooey"),
    true,
  );
  assert.equal(batchNotifications, 1);

  anim.setTabAnimationStyle("rubber");
  assert.equal(anim.getTabAnimationStyle(), "rubber");
  assert.equal(attrs.get("data-tab-animation"), "rubber");
  assert.equal(batchNotifications, 2);

  anim.setTabAnimationStyle("off");
  assert.equal(anim.getTabAnimationStyle(), "off");
  assert.equal(attrs.get("data-tab-animation"), "off");
  assert.equal(anim.isFeatureMotionAllowed("tabs"), false);
  assert.equal(batchNotifications, 3);

  anim.setTabAnimationStyle("invalid");
  assert.equal(anim.getTabAnimationStyle(), "slide");
  assert.equal(attrs.get("data-tab-animation"), "slide");
  assert.equal(anim.isFeatureMotionAllowed("tabs"), true);
  assert.equal(batchNotifications, 4);

  // Multi-variation styles + individual toggles + DTO roundtrip
  anim.updateAnimationPreferences({
    surfaceStyle: "fade",
    hoverRail: false,
    seekRuler: false,
    dataCharts: false,
  });
  assert.equal(attrs.get("data-anim-surfaces"), "fade");
  assert.equal(attrs.get("data-anim-hover-rail"), "off");
  assert.equal(attrs.get("data-anim-seek"), "off");
  assert.equal(attrs.get("data-anim-charts"), "off");
  assert.equal(attrs.has("data-anim-icons"), false);
  assert.equal(anim.isFeatureMotionAllowed("surfaces"), true);
  assert.equal(anim.isFeatureMotionAllowed("hoverRail"), false);
  assert.equal(anim.isFeatureMotionAllowed("seekRuler"), false);
  assert.equal(anim.isFeatureMotionAllowed("iconMorph"), true);

  anim.updateAnimationPreferences({ surfaceStyle: "off" });
  assert.equal(anim.isFeatureMotionAllowed("surfaces"), false);

  const dto = anim.toAnimationPreferencesDto(anim.getAnimationPreferences());
  assert.equal(dto.surface_style, "off");
  assert.equal(Object.hasOwn(dto, "empty_screen_style"), false);
  assert.equal(dto.hover_rail, false);
  assert.equal(dto.seek_ruler, false);
  const hydrated = anim.fromAnimationPreferencesDto({ ...dto, empty_screen_style: "off" }, "rubber");
  assert.equal(Object.hasOwn(hydrated, "emptyScreenStyle"), false);
  assert.equal(Object.hasOwn(anim.normalizeAnimationPreferences({ emptyScreenStyle: "grid" }), "emptyScreenStyle"), false);
  assert.equal(hydrated.surfaceStyle, "off");
  assert.equal(hydrated.hoverRail, false);

  // Resetting toggles keeps style choices intact
  anim.resetAnimationToggles();
  assert.equal(anim.getAnimationPreferences().surfaceStyle, "off");
  assert.equal(anim.getAnimationPreferences().hoverRail, true);
  assert.equal(anim.getAnimationPreferences().seekRuler, true);
  assert.equal(attrs.has("data-anim-hover-rail"), false);
  assert.equal(attrs.has("data-anim-seek"), false);

  // Full reset restores defaults
  anim.resetAnimationPreferences();
  assert.equal(
    anim.areAnimationPreferencesEqual(
      anim.getAnimationPreferences(),
      anim.DEFAULT_ANIMATION_PREFERENCES,
    ),
    true,
  );

  // Storage write failure preserves consistent in-memory preferences
  let failWrites = true;
  globalThis.localStorage.setItem = (k, v) => {
    if (failWrites) throw new Error("QuotaExceededError");
    store.set(k, String(v));
  };
  anim.updateAnimationPreferences({ tabStyle: "rubber", hudToast: false });
  assert.equal(anim.getAnimationPreferences().tabStyle, "rubber");
  assert.equal(anim.getAnimationPreferences().hudToast, false);
  failWrites = false;
  anim.resetAnimationPreferences();
});

test("GooeySimulation transfers mass via flying stretched drops, wobbles destination, and settles cleanly", () => {
  const physics = loadTs("src/components/motion/gooeyPhysics.ts");
  const from = { x: 8, y: 4, w: 96, h: 32, r: 16 };
  const to = { x: 260, y: 4, w: 120, h: 32, r: 16 };

  const [hr, hg, hb, ha] = physics.parseCssColorToRgba("#c4b5fd");
  assert.ok(hr > 0.7 && hg > 0.65 && hb > 0.95 && ha === 1);
  const [rr, rg, rb, ra] = physics.parseCssColorToRgba("rgba(127, 199, 255, 0.5)");
  assert.ok(Math.abs(rr - 127 / 255) < 1e-4);
  assert.ok(Math.abs(rg - 199 / 255) < 1e-4);
  assert.ok(Math.abs(rb - 1) < 1e-4);
  assert.equal(ra, 0.5);

  const sim = new physics.GooeySimulation({}, makeSeededRandom(42));
  sim.transitionTo("a", from, "b", to, 0);

  let maxDrops = 0;
  let maxTailLen = 0;
  let sawSourcePill = false;
  let sawMidFlightEmpty = false;
  let maxTargetWidth = 0;
  let lastSnap = sim.step(0);
  const firstBoxesRef = lastSnap.boxes;
  const firstDropsRef = lastSnap.drops;

  for (let now = 16; now <= 2200; now += 16) {
    lastSnap = sim.step(now);
    assert.equal(lastSnap.boxes, firstBoxesRef, "Snapshot boxes buffer should be reused across frames");
    assert.equal(lastSnap.drops, firstDropsRef, "Snapshot drops buffer should be reused across frames");
    maxDrops = Math.max(maxDrops, lastSnap.drops.length);
    if (lastSnap.boxes.some((box) => box.cx < 100)) {
      sawSourcePill = true;
    }
    if (lastSnap.boxes.length === 0 && lastSnap.drops.length > 0) {
      sawMidFlightEmpty = true;
    }
    for (const drop of lastSnap.drops) {
      assert.ok(Number.isFinite(drop.x) && Number.isFinite(drop.y) && drop.r > 0);
      maxTailLen = Math.max(maxTailLen, Math.hypot(drop.tx, drop.ty));
    }
    for (const box of lastSnap.boxes) {
      if (box.cx > 250) {
        maxTargetWidth = Math.max(maxTargetWidth, box.hw * 2);
      }
    }
    if (lastSnap.settled) break;
  }

  assert.ok(maxDrops >= 6 && maxDrops <= physics.GOOEY_MAX_DROPS, `Unexpected drop count: ${maxDrops}`);
  assert.ok(maxTailLen > 0.5, "Flying drops must exhibit velocity-stretched capsule tails");
  assert.equal(sawSourcePill, true, "Source pill must shrink away as drops emerge");
  assert.equal(sawMidFlightEmpty, true, "Pill mass should break completely into flying drops mid-flight");
  assert.ok(maxTargetWidth > to.w * 0.99, "Destination pill must inflate to full width");
  assert.equal(lastSnap.settled, true, "Simulation must settle cleanly");
  assert.ok(physics.DEFAULT_GOOEY_CONFIG.animationTimeMs < 500, "Transition should stay snappy");
  assert.equal(lastSnap.drops.length, 0);
  assert.equal(lastSnap.boxes.length, 1);
  assert.ok(Math.abs(lastSnap.boxes[0].hw * 2 - to.w) < 0.1);
  assert.ok(Math.abs(lastSnap.boxes[0].hh * 2 - to.h) < 0.1);
});

test("GooeySimulation redirects mid-flight drops on rapid tab switches and respects reducedMotion", () => {
  const physics = loadTs("src/components/motion/gooeyPhysics.ts");
  const a = { x: 8, y: 4, w: 96, h: 32, r: 10 };
  const b = { x: 140, y: 4, w: 96, h: 32, r: 10 };
  const c = { x: 272, y: 4, w: 112, h: 32, r: 10 };

  const sim = new physics.GooeySimulation({}, makeSeededRandom(7));
  sim.transitionTo("a", a, "b", b, 0);
  for (let now = 16; now <= 160; now += 16) {
    sim.step(now);
  }
  sim.transitionTo("b", b, "c", c, 176);

  let snap = sim.step(192);
  for (let now = 208; now <= 2600; now += 16) {
    snap = sim.step(now);
    if (snap.settled) break;
  }

  assert.equal(snap.settled, true);
  assert.equal(snap.boxes.length, 1);
  assert.ok(Math.abs(snap.boxes[0].cx - (c.x + c.w * 0.5)) < 0.1);

  sim.transitionTo("c", c, "a", a, 2700);
  const reduced = sim.step(2716, true);
  assert.equal(reduced.settled, true);
  assert.equal(reduced.drops.length, 0);
  assert.ok(Math.abs(reduced.boxes[0].cx - (a.x + a.w * 0.5)) < 0.1);
});

test("RubberSegmentSimulation stretches across the gap, squashes past edge, and settles cleanly", () => {
  const gooeyPhysics = loadTs("src/components/motion/gooeyPhysics.ts");
  const rubber = loadTs("src/components/motion/rubberSegmentPhysics.ts", {
    "./gooeyPhysics": gooeyPhysics,
  });

  const from = { x: 8, y: 4, w: 96, h: 32, r: 10 };
  const to = { x: 112, y: 4, w: 96, h: 32, r: 10 };

  const sim = new rubber.RubberSegmentSimulation();
  sim.start(from, to, 1, 0);

  let maxWidth = from.w;
  let maxTrailingOvershoot = 0;
  let maxFrameStepPx = 0;
  let prevRect = sim.step(0).rect;
  let settledAtMs = -1;
  let lastSnap = { rect: prevRect, settled: false };

  for (let now = 16; now <= 1500; now += 16) {
    lastSnap = sim.step(now);
    maxWidth = Math.max(maxWidth, lastSnap.rect.w);
    maxTrailingOvershoot = Math.max(maxTrailingOvershoot, lastSnap.rect.x - to.x);
    maxFrameStepPx = Math.max(
      maxFrameStepPx,
      Math.abs(lastSnap.rect.x - prevRect.x),
      Math.abs(lastSnap.rect.x + lastSnap.rect.w - (prevRect.x + prevRect.w)),
    );
    prevRect = lastSnap.rect;
    if (lastSnap.settled) {
      settledAtMs = now;
      break;
    }
  }

  assert.ok(maxWidth > from.w * 1.4, `Expected rubber stretch across gap, got maxWidth=${maxWidth}`);
  assert.ok(
    maxTrailingOvershoot > 1.5 && maxTrailingOvershoot < 6,
    `Expected smooth ~3.5px squash overshoot, got ${maxTrailingOvershoot.toFixed(2)}px`,
  );
  assert.equal(lastSnap.settled, true, "Rubber transition must settle cleanly");
  assert.ok(settledAtMs > 0 && settledAtMs <= 800, `Rubber should settle crisply, took ${settledAtMs}ms`);
  assert.ok(Math.abs(lastSnap.rect.x - to.x) < 0.1);
  assert.ok(Math.abs(lastSnap.rect.w - to.w) < 0.1);
  assert.ok(maxFrameStepPx < 45, `Unexpected single-frame edge jump: ${maxFrameStepPx.toFixed(2)}px`);

  // Verify the final frame settles smoothly without a snap jump on completion.
  const preSettle = sim.step(0);
  assert.equal(preSettle.settled, true);

  // Vertical list transition + reduced motion immediate settle
  const vFrom = { x: 4, y: 10, w: 120, h: 32, r: 8 };
  const vTo = { x: 4, y: 50, w: 120, h: 32, r: 8 };
  sim.start(vFrom, vTo, 1, 2000);
  const vMid = sim.step(2060);
  assert.ok(vMid.rect.h > vFrom.h * 1.3, "Vertical rubber rail should stretch along Y");
  const reduced = sim.step(2076, true);
  assert.equal(reduced.settled, true);
  assert.ok(Math.abs(reduced.rect.y - vTo.y) < 0.1);
});

test("railGeometry converts zoomed, bordered, and scrolled rects into exact padding-box space", () => {
  const geo = loadTs("src/components/motion/railGeometry.ts");
  const rect = geo.toRailLocalRect(
    { left: 105, top: 55, width: 208, height: 36 },
    { left: 100, top: 50 },
    1,
    1,
    40,
    0,
    1.2,
    1.2,
    "10px",
  );
  // (105 - 100) / 1.2 - 1 + 40 = 43.1667, width = 208 / 1.2 = 173.3333
  assert.ok(Math.abs(rect.x - (5 / 1.2 - 1 + 40)) < 1e-4);
  assert.ok(Math.abs(rect.y - (5 / 1.2 - 1)) < 1e-4);
  assert.ok(Math.abs(rect.w - 208 / 1.2) < 1e-4);
  assert.ok(Math.abs(rect.h - 36 / 1.2) < 1e-4);
  assert.equal(rect.r, 10);
});

test("SelectionRail, WebGL2 & Rubber engines, AnimationsSettingsSection, Rust UiSettings, and CSS stay wired together", () => {
  const read = (p) => fs.readFileSync(path.join(rootDir, p), "utf8");

  const rail = read("src/components/motion/SelectionRail.tsx");
  assert.match(rail, /useTabAnimationStyle/);
  assert.match(rail, /createGooeyAnimationHandle/);
  assert.match(rail, /createRubberAnimationHandle/);
  assert.match(rail, /from "\.\/railGeometry"/);
  assert.match(rail, /gooey = true/);
  assert.match(rail, /data-gooey-active=\{useGooey \? "true" : undefined\}/);
  assert.match(rail, /new ResizeObserver\(snapSelection\)/);
  assert.match(rail, /getRailTravelDistance\(fromRect, nextGeo\.rect\) >= 2/);
  assert.match(rail, /!isInternalOverlayNode\(node\)/);

  const webgl = read("src/components/motion/gooeyWebglEngine.ts");
  assert.match(webgl, /#version 300 es/);
  assert.match(webgl, /MAX_GL_POOL = 2/);
  assert.match(webgl, /uniform vec4 uPill;/);
  assert.match(webgl, /readRailPaddingSize\(root\)/);
  assert.match(webgl, /--surface-accent-subtle/);
  assert.match(webgl, /--surface-accent-hover/);
  assert.doesNotMatch(webgl, /edgeSheen/);
  assert.doesNotMatch(webgl, /root\.offsetWidth/);
  assert.doesNotMatch(webgl, /uShadow/);
  assert.match(webgl, /webglcontextlost/);

  const rubberDom = read("src/components/motion/rubberSegmentDom.ts");
  assert.match(rubberDom, /RUBBER_OVERLAY_CLASS = "selection-rail__rubber-overlay"/);
  assert.match(rubberDom, /overlay\.style\.clipPath/);
  assert.match(rubberDom, /readRailPaddingSize\(root\)/);
  assert.doesNotMatch(rubberDom, /root\.offsetWidth/);
  assert.doesNotMatch(rubberDom, /marker\.style\.width/);
  assert.match(rubberDom, /createRubberAnimationHandle\(\s*root:/);

  const animationsSection = read("src/components/settings/sections/AnimationsSettingsSection.tsx");
  assert.match(
    animationsSection,
    /changed=\{animationsEnabled && prefs\.tabStyle !== DEFAULT_TAB_ANIMATION_STYLE\}/,
  );
  assert.match(
    animationsSection,
    /changed=\{animationsEnabled && prefs\.surfaceStyle !== DEFAULT_SURFACE_ANIMATION_STYLE\}/,
  );
  assert.match(animationsSection, /id: "off"/);
  assert.match(animationsSection, /id: "rubber"/);
  assert.match(animationsSection, /id: "fade"/);
  assert.doesNotMatch(animationsSection, /emptyScreenStyle|emptyScreenAnimationTitle/);
  const startScreen = read("src/components/player/empty-screen/EmptyScreenInteractive.tsx");
  assert.match(startScreen, /<DotGridField/);
  assert.match(startScreen, /<EtherBrandMark/);
  assert.doesNotMatch(startScreen, /useMotionAllowed|useAnimationPreferences/);
  assert.match(animationsSection, /role="switch"/);
  assert.doesNotMatch(
    animationsSection,
    /previewTab|animations-tab-preview|animations-style-option__desc|animations-disabled-hint/,
  );

  const chapters = read("src/components/modals/ChaptersModal.tsx");
  assert.match(chapters, /gooey=\{false\}/);

  const motionCss = read("src/styles/base/motion.css");
  assert.match(motionCss, /\.selection-rail__goo-canvas/);
  assert.match(motionCss, /\.selection-rail__rubber-overlay/);
  assert.match(motionCss, /html\[data-tab-animation="off"\] \.selection-rail__marker/);
  assert.match(motionCss, /html\[data-tab-animation="slide"\] \.selection-rail__goo-canvas/);
  assert.match(motionCss, /html\[data-tab-animation="rubber"\] \.selection-rail__goo-canvas/);
  assert.match(motionCss, /html\[data-tab-animation="gooey"\] \.selection-rail__rubber-overlay/);
  assert.match(motionCss, /html\[data-anim-surfaces="off"\]/);
  assert.match(motionCss, /html\[data-anim-icons="off"\]/);
  assert.match(motionCss, /html\[data-anim-charts="off"\]/);
  assert.match(motionCss, /transition-property: color, border-color, box-shadow, filter, opacity !important;/);
  assert.doesNotMatch(motionCss, /\.selection-rail\[data-gooey-active="true"\]/);
  assert.doesNotMatch(motionCss, /color: var\(--text-primary\) !important;/);
  assert.doesNotMatch(motionCss, /color: var\(--on-accent\) !important;/);

  const appearanceCss = read("src/styles/modals/settings/player-appearance-settings.css");
  assert.match(appearanceCss, /\.animations-style-grid--4/);
  assert.match(appearanceCss, /\.animations-toggles-grid/);
  assert.match(appearanceCss, /\.animations-switch__thumb/);
  assert.doesNotMatch(appearanceCss, /animations-tab-preview|animations-disabled-hint/);

  const appTab = read("src/components/settings/tabs/AppearanceSettingsTab.tsx");
  assert.match(appTab, /AnimationsSettingsSection/);
  assert.match(appTab, /sectionId="app_animations"/);
  assert.doesNotMatch(appTab, /InterfaceAnimationsCard/);

  const rustSettings = read("src-tauri/src/commands/settings.rs");
  assert.match(rustSettings, /pub tab_animation_style: Option<String>/);
  assert.match(rustSettings, /pub animation_preferences: Option<AnimationPreferencesSettings>/);

  const settingsSync = read("src/theme/settingsSync.ts");
  assert.match(settingsSync, /tab_animation_style\?: TabAnimationStyle/);
  assert.match(settingsSync, /animation_preferences\?: AnimationPreferencesDto/);
  assert.match(settingsSync, /ANIMATION_PREFERENCES_CHANGED_EVENT/);
  assert.match(settingsSync, /TAB_ANIMATION_STYLE_CHANGED_EVENT/);

  const presets = read("src/utils/presetsUtils.ts");
  assert.match(presets, /tabAnimationStyle\?: TabAnimationStyle/);
  assert.match(presets, /animationPreferences\?: AnimationPreferences/);

  for (const removed of [
    "src/components/settings/appearance/InterfaceAnimationsCard.tsx",
    "src/components/motion/gooeySelectionMath.ts",
    "src/components/motion/gooeySelectionDom.ts",
  ]) {
    assert.equal(fs.existsSync(path.join(rootDir, removed)), false, `${removed} should be removed`);
  }
});
