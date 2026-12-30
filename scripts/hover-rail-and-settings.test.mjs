import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const read = (relPath) => readFileSync(path.join(root, relPath), "utf8");

const geometrySource = read("src/components/motion/hoverRailGeometry.ts");
const { outputText } = ts.transpileModule(geometrySource, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { isDisabledTarget, measureTargetRect, resolveTargetInScope } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("SettingsModal and SettingsPanel render tab sections synchronously without per-tab Suspense", () => {
  assert.equal(existsSync(path.join(root, "src/components/settings/lib/lazySettingsTabs.ts")), false);

  for (const file of [
    "src/components/modals/SettingsModal.tsx",
    "src/components/settings/SettingsPanel.tsx",
  ]) {
    const content = read(file);
    assert.doesNotMatch(content, /lazySettingsTabs/);
    assert.doesNotMatch(content, /<Suspense\b/);
    assert.match(content, /AppearanceSettingsTab/);
    assert.match(content, /PresetsSection/);
    assert.match(content, /UpscalingSettingsSection/);
    assert.match(content, /HotkeysSettingsTab/);
    assert.match(content, /SystemSettingsTab/);
    assert.match(content, /applySettingsModalSnapshot/);
  }
});

function assertSetterOnlyInsideHooksOrHandlers(relPath, setterName) {
  const source = read(relPath);
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function visit(node, insideCallbackDepth) {
    if (ts.isCallExpression(node) && node.expression.getText(sf) === setterName) {
      assert.ok(
        insideCallbackDepth > 0,
        `${relPath}: ${setterName} must not be invoked directly during render`,
      );
    }
    const entersEffectOrHandler =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["useEffect", "useLayoutEffect", "useCallback"].includes(node.expression.text);
    const nextDepth = entersEffectOrHandler ? insideCallbackDepth + 1 : insideCallbackDepth;
    ts.forEachChild(node, (child) => visit(child, nextDepth));
  }
  visit(sf, 0);
}

test("AccordionSection and DeferredPlaylistDrawer never call setState synchronously during render", () => {
  assertSetterOnlyInsideHooksOrHandlers(
    "src/components/settings/components/AccordionSection.tsx",
    "setHasOpened",
  );
  assertSetterOnlyInsideHooksOrHandlers(
    "src/components/settings/components/AccordionSection.tsx",
    "setIsRestingClosed",
  );
  assertSetterOnlyInsideHooksOrHandlers(
    "src/components/player/playerOverlayPreload.ts",
    "setHasOpened",
  );
});

test("GeneralSettingsTab uses explicit snapshot status instead of nullable sentinel", () => {
  const general = read("src/components/settings/tabs/GeneralSettingsTab.tsx");
  assert.match(general, /videoAudioSnapshotState\?\s*:\s*VideoAudioSnapshotState/);
  assert.doesNotMatch(general, /videoAudioSnapshot\s*===\s*null/);
});

test("GeneralSettingsTab wires HDR display auto-detection and Dolby Vision Safe Mode", () => {
  const general = read("src/components/settings/tabs/GeneralSettingsTab.tsx");
  const snapshot = read("src/components/settings/lib/settingsModalSnapshot.ts");

  assert.match(snapshot, /hdr_target_mode:\s*string/);
  assert.match(snapshot, /dolby_vision_safe_mode:\s*boolean/);
  assert.match(snapshot, /display_hdr_supported:\s*boolean/);
  assert.match(snapshot, /display_hdr_enabled:\s*boolean/);

  assert.match(general, /useHdrSettings\(\)/);
  const hdr = read("src/components/settings/lib/useHdrSettings.ts");
  assert.match(hdr, /set_hdr_target_mode_setting/);
  assert.match(hdr, /set_dolby_vision_safe_mode_setting/);
  assert.match(hdr, /set_hdr_tone_mapping_setting/);
  assert.match(hdr, /hdr-display-status-changed/);
  assert.match(hdr, /get_hdr_display_status/);
});

test("measureTargetRect accounts for CSS zoom and container scroll offset", () => {
  const container = {
    offsetWidth: 200,
    offsetHeight: 160,
    clientLeft: 1,
    clientTop: 1,
    scrollLeft: 0,
    scrollTop: 120,
    getBoundingClientRect: () => ({ left: 100, top: 80, width: 250, height: 200 }),
  };
  const target = {
    getBoundingClientRect: () => ({ left: 112.5, top: 105, width: 225, height: 40 }),
  };

  const rect = measureTargetRect(container, target);
  assert.equal(rect.left, 9);
  assert.equal(rect.top, 139);
  assert.equal(rect.width, 180);
  assert.equal(rect.height, 32);
});

test("isDisabledTarget filters native disabled and aria-disabled controls", () => {
  assert.equal(isDisabledTarget({ disabled: true, getAttribute: () => null }), true);
  assert.equal(isDisabledTarget({ disabled: false, getAttribute: () => "true" }), true);
  assert.equal(isDisabledTarget({ disabled: false, getAttribute: () => null }), false);
});

test("resolveTargetInScope enforces containment, disabled checks, and scopeFilter", () => {
  const previousElement = globalThis.Element;
  class FakeElement {
    constructor({ disabled = false, ariaDisabled = null, candidate = null, outside = false } = {}) {
      this.disabled = disabled;
      this.ariaDisabled = ariaDisabled;
      this.candidate = candidate;
      this.outside = outside;
    }
    getAttribute(name) {
      return name === "aria-disabled" ? this.ariaDisabled : null;
    }
    closest() {
      return this.candidate ?? this;
    }
  }
  globalThis.Element = FakeElement;

  try {
    const insideTarget = new FakeElement();
    const disabledTarget = new FakeElement({ disabled: true });
    const outsideTarget = new FakeElement({ outside: true });
    const nestedChild = new FakeElement({ candidate: insideTarget });
    const container = {
      contains: (node) => Boolean(node && !node.outside),
    };

    assert.equal(resolveTargetInScope(container, nestedChild, "[data-hover-rail-target]"), insideTarget);
    assert.equal(resolveTargetInScope(container, disabledTarget, "[data-hover-rail-target]"), null);
    assert.equal(resolveTargetInScope(container, outsideTarget, "[data-hover-rail-target]"), null);
    assert.equal(
      resolveTargetInScope(container, insideTarget, "[data-hover-rail-target]", () => false),
      null,
    );
  } finally {
    globalThis.Element = previousElement;
  }
});

test("hover rail styles preserve SelectionRail priority in motion.css and use shared track component", () => {
  const motionCss = read("src/styles/base/motion.css");
  assert.match(motionCss, /@layer hover-rail,\s*selection-rail;/);
  assert.match(motionCss, /html\.no-animations \.hover-rail/);
  assert.match(motionCss, /@media \(prefers-reduced-motion: reduce\)/);

  for (const file of [
    "src/components/player/controls/track-popover/TrackPopovers.tsx",
    "src/components/player/controls/SpeedPopover.tsx",
    "src/components/player/controls/ControlsOverflow.tsx",
    "src/components/player/NavigationPopover.tsx",
    "src/components/player/PlaylistDrawer.tsx",
    "src/components/player/ExplorerPanel.tsx",
    "src/components/player/SavedPlaylistPanel.tsx",
    "src/components/modals/ChaptersModal.tsx",
    "src/components/subtitles/TrackPicker.tsx",
    "src/components/modals/update/VersionPicker.tsx",
    "src/components/modals/media-info-overlay/MediaInfoTracksSection.tsx",
  ]) {
    const source = read(file);
    assert.match(source, /useHoverRail/, `${file} must wire useHoverRail`);
    assert.match(source, /HoverRailTrack/, `${file} must render HoverRailTrack`);
  }
});

test("ContextMenu and useMenuHoverRail share matching target and submenu anchor selectors", () => {
  const contextMenu = read("src/components/player/ContextMenu.tsx");
  const menuRail = read("src/components/player/contextMenu/useMenuHoverRail.ts");

  assert.doesNotMatch(contextMenu, /data-menu-hover-target/);
  assert.match(contextMenu, /data-hover-rail-target="true"/);
  assert.match(contextMenu, /data-context-menu-anchor=\{submenuId\}/);
  assert.match(menuRail, /targetSelector:\s*'\[data-hover-rail-target="true"\]'/);
  assert.match(menuRail, /\[data-context-menu-anchor\]/);
  assert.match(menuRail, /\.context-menu__submenu:not\(\[data-submenu-exiting="true"\]\):hover/);
});
