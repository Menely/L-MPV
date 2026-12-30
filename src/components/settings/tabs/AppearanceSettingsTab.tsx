import { PlayerAppearanceCard } from "../appearance/PlayerAppearanceCard";
import { SettingsWindowCard } from "../appearance/SettingsWindowCard";
import { AnimationsSettingsSection } from "../sections/AnimationsSettingsSection";
import { SettingsIcon } from "../components/SettingsIcon";
import { useState, useCallback, useEffect } from "react";
import {
  Palette, Type, Maximize2, SlidersHorizontal, Square, FolderOpen, Eye
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { AccordionSection } from "../components/AccordionSection";
import { ColorSchemeSection } from "../components/ColorSchemeSection";
import { AppIconSettingsSection } from "../sections/AppIconSettingsSection";
import { AmbientSettingsSection } from "../sections/AmbientSettingsSection";
import { VisualizationSettingsSection } from "../sections/VisualizationSettingsSection";
import { ControlButtonsSettings } from "../components/ControlButtonsSettings";
import { optionCardStyle, optionResetBtnStyle, optionBtnStyle, optionBtnClassName } from "../components/optionCardStyles";
import { VerticalSlider } from "../appearance/ambientPrimitives";
import {
  UiRadiusLevel,
  UiScaleMode,
  UiFontId,
  UI_RADIUS_PRESETS,
  UI_SCALE_PRESETS,
  UI_FONT_PRESETS,
  CustomFontItem,
  registerCustomFont,
} from "../../../theme/tokens";
import { TimeDisplayPosition } from "../../../utils/timePositionUtils";
import { TimeFormatMode } from "../../../utils/timeFormatUtils";
import { ControlBarStyle } from "../../../theme/controlBarStyle";
import {
  saveSeekStepSeconds,
  saveSkipOpeningSeconds,
} from "../../../utils/seekUtils";
import type { AmbientSettings } from "../../../utils/ambientSettingsUtils";

export interface AppearanceSettingsTabProps {
  uiRadius: { level: UiRadiusLevel, value: number };
  saveUiRadius: (level: UiRadiusLevel, value: number) => void;
  setUiRadius: (r: { level: UiRadiusLevel, value: number }) => void;
  uiScale: { mode: UiScaleMode, value: number };
  saveUiScale: (mode: UiScaleMode, value: number) => void;
  setUiScale: (s: { mode: UiScaleMode, value: number }) => void;
  uiOpacity: number;
  saveUiOpacity: (o: number) => void;
  setUiOpacity: (o: number) => void;
  uiFont: UiFontId;
  saveUiFont: (f: UiFontId, customFamily?: string) => void;
  setUiFont: (f: UiFontId) => void;
  timePosition: TimeDisplayPosition;
  saveTimePosition: (p: TimeDisplayPosition) => void;
  setTimePosition: (p: TimeDisplayPosition) => void;
  timeFormat: TimeFormatMode;
  saveTimeFormat: (f: TimeFormatMode) => void;
  setTimeFormat: (f: TimeFormatMode) => void;
  controlBarStyle: ControlBarStyle;
  saveControlBarStyle: (s: ControlBarStyle) => void;
  setControlBarStyle: (s: ControlBarStyle) => void;
  ambientSettings: AmbientSettings;
  updateAmbient: (updates: Partial<AmbientSettings>, immediateSave?: boolean) => void;
  visibleButtons: Record<string, boolean>;
  setVisibleButtons: (v: Record<string, boolean>) => void;
  skipOpeningSeconds: number;
  setSkipOpeningSeconds: (v: number) => void;
  seekStepSeconds: number;
  setSeekStepSeconds: (v: number) => void;
  animationsEnabled: boolean;
  setAnimationsEnabled: (v: boolean) => void;
  openSections: Record<string, boolean>;
  onToggleSection: (id: string) => void;
}

import { useTranslation } from "../../../i18n/LanguageContext";

let cachedUserCustomFonts: CustomFontItem[] | null = null;
let cachedUserCustomFontsAt = 0;
let fontsFolderOpenedSinceLastCheck = false;

export function AppearanceSettingsTab(props: AppearanceSettingsTabProps) {
  const { dict } = useTranslation();
  const {
    uiRadius, saveUiRadius, setUiRadius,
    uiScale, saveUiScale, setUiScale,
    uiFont, saveUiFont, setUiFont,
    ambientSettings, updateAmbient,
    visibleButtons, setVisibleButtons,
    skipOpeningSeconds, setSkipOpeningSeconds,
    seekStepSeconds, setSeekStepSeconds,
    animationsEnabled, setAnimationsEnabled,
    openSections, onToggleSection: toggleSection,
  } = props;

  // ── Custom fonts from fonts/ directory ──────────────────────────────────
  const [customFonts, setCustomFonts] = useState<CustomFontItem[]>(
    () => cachedUserCustomFonts ?? [],
  );

  const loadFonts = useCallback(async (force = false) => {
    if (
      !force &&
      !fontsFolderOpenedSinceLastCheck &&
      cachedUserCustomFonts !== null &&
      Date.now() - cachedUserCustomFontsAt < 10000
    ) {
      return;
    }
    try {
      const items = await invoke<CustomFontItem[]>("get_custom_fonts");
      const userFonts = (items || []).filter((f) => !f.is_builtin);
      cachedUserCustomFonts = userFonts;
      cachedUserCustomFontsAt = Date.now();
      fontsFolderOpenedSinceLastCheck = false;
      setCustomFonts((prev) => {
        if (
          prev.length === userFonts.length &&
          prev.every((p, i) => p.id === userFonts[i]?.id)
        ) {
          return prev;
        }
        return userFonts;
      });

      // Background registration of detected custom fonts
      for (const font of userFonts) {
        registerCustomFont(font).catch(() => {});
      }
    } catch (e) {
      console.error("Ошибка загрузки пользовательских шрифтов:", e);
    }
  }, []);

  useEffect(() => {
    void loadFonts(false);
    const handleFocus = () => {
      if (fontsFolderOpenedSinceLastCheck || Date.now() - cachedUserCustomFontsAt >= 15000) {
        void loadFonts(true);
      }
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [loadFonts]);

  const handleOpenFontsFolder = useCallback(async () => {
    fontsFolderOpenedSinceLastCheck = true;
    try {
      await invoke("open_fonts_folder");
    } catch (e) {
      console.error("Ошибка открытия папки шрифтов:", e);
    }
  }, []);

  const handleButtonVisibilityChange = useCallback((id: string, enabled: boolean) => {
    const updated = { ...visibleButtons, [id]: enabled };
    setVisibleButtons(updated);
    localStorage.setItem("l-mpv-visible-buttons", JSON.stringify(updated));
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
  }, [setVisibleButtons, visibleButtons]);

  const handleSeekStepChange = useCallback((value: number) => {
    setSeekStepSeconds(value);
    if (value > 0) saveSeekStepSeconds(value);
  }, [setSeekStepSeconds]);

  const handleSkipOpeningChange = useCallback((value: number) => {
    setSkipOpeningSeconds(value);
    if (value > 0) saveSkipOpeningSeconds(value);
  }, [setSkipOpeningSeconds]);

  return (
    <>
                  <div className="modal__section settings-stack">
              {/* 1. Color scheme (Unified category: player color, accents, glow) */}
              <AccordionSection
                isOpen={!!openSections["app_color_scheme"]}
                sectionId="app_color_scheme"
                onToggleSection={toggleSection}
                icon={<Palette size={18} />}
                title={dict.settings.appearance.appearanceSection}
                >
                <ColorSchemeSection />
              </AccordionSection>

              {/* 2.1 Interface settings (Unified category: corner radius, scale, opacity) */}
              <AccordionSection
                isOpen={!!openSections["app_interface"]}
                sectionId="app_interface"
                onToggleSection={toggleSection}
                icon={<SlidersHorizontal size={18} />}
                title={dict.settings.appearance.interfaceSection}
                >


                {/* ── Helper styles for interface settings sub-blocks ── */}
                {(() => {
                  const cardStyle = optionCardStyle;
                  const btnStyle = optionBtnStyle;

                  return (
                    <>
                      <PlayerAppearanceCard {...props} />
                      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)", marginBottom: "var(--space-5)" }}>
                        


                        {/* ── 3-column grid ── */}
                        <div className="ui-ergonomics-grid">

                          {/* Column 1: Corner radius */}
                          <div className="option-card ui-ergonomics-card" style={{ ...cardStyle, flex: 1, minHeight: 185 }}>
                            <div className="block-head">
                              <div className="row-center row-gap-3">
                                <SettingsIcon><Square size={14} className="t-accent" /></SettingsIcon>
                                <span className="t-label">
                                  {dict.settings.appearance.roundingLabel}
                                </span>
                              </div>
                              <span style={{ fontSize: "var(--fs-xs)", fontWeight: 700, color: "var(--accent-text)", fontVariantNumeric: "tabular-nums" }}>
                                {uiRadius.value} px
                              </span>
                            </div>

                            <div className="ui-ergonomics-control-row" style={{ display: "flex", gap: "var(--space-5)", flex: 1, minHeight: 0, alignItems: "stretch" }}>
                              {/* 2x2 grid for presets */}
                              <div
                                style={{
                                  display: "grid",
                                   gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                                   gridTemplateRows: "repeat(2, minmax(0, 1fr))",
                                   gap: "var(--space-2)",
                                   flex: 1,
                                  minWidth: 0,
                                  minHeight: 0,
                                }}
                                >
                                {(Object.keys(UI_RADIUS_PRESETS) as (Exclude<UiRadiusLevel, "custom">)[])
                                  .filter(level => level !== "none")
                                  .map((level) => {
                                    const preset = UI_RADIUS_PRESETS[level];
                                    const isSel = uiRadius.value === preset.controlsRadius;
                                    const visualRadius =
                                      level === "minimal"
                                        ? "1.5px"
                                        : level === "default"
                                        ? "6px"
                                        : level === "smooth"
                                        ? "13px"
                                        : "999px";
                                    return (
                                      <button
                                        key={level}
                                        type="button"
                                        className={optionBtnClassName(isSel)}
                                        onClick={() => {
                                          setUiRadius({ level, value: preset.controlsRadius });
                                          saveUiRadius(level, preset.controlsRadius);
                                        }}
                                        style={{
                                          ...btnStyle(isSel, "5px 4px"),
                                          gap: "var(--space-2)",
                                          minHeight: 56,
                                        }}
                                        >
                                        <div
                                          style={{
                                            width: 46,
                                            height: 25,
                                            border: `1.5px solid ${isSel ? "var(--selection-frame)" : "var(--border-hover)"}`,
                                            borderRadius: visualRadius,
                                            background: isSel ? "rgba(var(--accent-rgb, 127, 199, 255), 0.18)" : "rgba(255, 255, 255, 0.04)",
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            boxShadow: isSel ? "var(--selection-shadow)" : "none",
                                            transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
                                            flexShrink: 0,
                                          }}
                                          >
                                          <div
                                            style={{
                                              width: 20,
                                              height: 3,
                                              borderRadius: visualRadius === "1.5px" ? "1px" : "999px",
                                              background: isSel ? "var(--accent)" : "rgba(255, 255, 255, 0.25)",
                                              transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
                                            }}
                                          />
                                        </div>
                                         <span style={{ fontSize: "var(--fs-2xs)", fontWeight: 600, lineHeight: 1.15, textAlign: "center", whiteSpace: "nowrap", letterSpacing: "normal", padding: "0 1px", maxWidth: "100%" }}>
                                           {dict.settings.appearance.roundingPresets[level === "default" ? "standard" : level] || preset.label}
                                         </span>
                                      </button>
                                    );
                                })}
                              </div>

                              {/* Vertical slider */}
                              <div className="ui-ergonomics-slider" style={{ width: 20, display: "flex", alignItems: "stretch", justifyContent: "center", flexShrink: 0 }}>
                                <VerticalSlider
                                  value={uiRadius.value}
                                  min={0}
                                  max={34}
                                  step={1}
                                  onChange={(val: number) => {
                                    const matched = (Object.keys(UI_RADIUS_PRESETS) as (Exclude<UiRadiusLevel, "custom">)[]).find(
                                      (k) => UI_RADIUS_PRESETS[k].controlsRadius === val
                                    );
                                    const nextLevel: UiRadiusLevel = matched || "custom";
                                    setUiRadius({ level: nextLevel, value: val });
                                    saveUiRadius(nextLevel, val);
                                  }}
                                  ariaLabel={dict.settings.appearance.radiusAria}
                                />
                              </div>
                            </div>
                          </div>

                          {/* Column 2: UI Scale */}
                          <div className="option-card ui-ergonomics-card" style={{ ...cardStyle, flex: 1, minHeight: 185 }}>
                            <div className="block-head">
                              <div className="row-center row-gap-3">
                                <SettingsIcon><Maximize2 size={14} className="t-accent" /></SettingsIcon>
                                <span className="t-label">
                                  {dict.settings.appearance.scaleLabel}
                                </span>
                              </div>
                              <div className="row-center row-gap-3">
                                <span style={{ fontSize: "var(--fs-xs)", fontWeight: 700, color: "var(--accent-text)", fontVariantNumeric: "tabular-nums" }}>
                                  {Math.round(uiScale.value * 100)}%
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUiScale({ mode: "auto", value: 1.0 });
                                    saveUiScale("auto", 1.0);
                                  }}
                                  style={{
                                    background: uiScale.mode === "auto" ? "var(--accent)" : "rgba(255,255,255,0.08)",
                                    color: uiScale.mode === "auto" ? "var(--on-accent)" : "var(--text-secondary)",
                                    border: "none",
                                    borderRadius: "var(--radius-xs)",
                                    width: 18,
                                    height: 18,
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    fontSize: "var(--fs-2xs)",
                                    fontWeight: "bold",
                                    cursor: "pointer",
                                    transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
                                  }}

                                  >
                                  A
                                </button>
                              </div>
                            </div>

                            <div className="ui-ergonomics-control-row" style={{ display: "flex", gap: "var(--space-5)", flex: 1, minHeight: 0, alignItems: "stretch" }}>
                              {/* 2x2 grid for presets */}
                              <div
                                style={{
                                  display: "grid",
                                   gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                                   gridTemplateRows: "repeat(2, minmax(0, 1fr))",
                                   gap: "var(--space-2)",
                                   flex: 1,
                                  minWidth: 0,
                                  minHeight: 0,
                                }}
                                >
                                {UI_SCALE_PRESETS.filter(p => ["compact", "standard", "medium", "large"].includes(p.id)).map((preset) => {
                                  const isSel = uiScale.mode === preset.id || (uiScale.mode !== "auto" && preset.value !== null && Math.abs(uiScale.value - preset.value) < 0.01);
                                  return (
                                    <button
                                      key={preset.id}
                                      type="button"
                                      className={optionBtnClassName(isSel)}
                                      onClick={() => {
                                        const nextVal = preset.value !== null ? preset.value : 1.0;
                                        setUiScale({ mode: preset.id, value: nextVal });
                                        saveUiScale(preset.id, nextVal);
                                      }}
                                      style={{
                                        ...btnStyle(isSel, "5px 4px"),
                                        gap: "var(--space-1)",
                                        minHeight: 56,
                                      }}
                                      >
                                      <span
                                        style={{
                                         fontSize: "var(--fs-2xs)",
                                         fontWeight: 600,
                                         lineHeight: 1.15,
                                         textAlign: "center",
                                         whiteSpace: "nowrap",
                                         letterSpacing: "normal",
                                         maxWidth: "100%",
                                        }}
                                        >
                                        {preset.id === "compact"
                                          ? dict.settings.appearance.scalePresets.compact
                                          : preset.id === "standard"
                                          ? dict.settings.appearance.scalePresets.standard
                                          : preset.id === "medium"
                                          ? dict.settings.appearance.scalePresets.medium
                                          : dict.settings.appearance.scalePresets.large}
                                      </span>
                                      <span style={{ fontSize: "var(--fs-3xs)", color: isSel ? "var(--text-primary)" : "var(--text-muted)", opacity: 0.85, fontWeight: 500 }}>
                                        {preset.badge}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>

                              {/* Vertical slider */}
                              <div className="ui-ergonomics-slider" style={{ width: 20, display: "flex", alignItems: "stretch", justifyContent: "center", flexShrink: 0 }}>
                                <VerticalSlider
                                  value={uiScale.value}
                                  min={0.70}
                                  max={2.00}
                                  step={0.05}
                                  onChange={(val: number) => {
                                    const matched = UI_SCALE_PRESETS.find((p) => p.value !== null && Math.abs(p.value - val) < 0.01);
                                    const nextMode = matched ? matched.id : "custom";
                                    setUiScale({ mode: nextMode, value: val });
                                    saveUiScale(nextMode, val);
                                  }}
                                  ariaLabel={dict.settings.appearance.scaleAria}
                                />
                              </div>
                            </div>
                          </div>

                          {/* Column 3: Fonts */}
                          <div className="option-card ui-ergonomics-card" style={{ ...cardStyle, flex: 1, minHeight: 185 }}>
                            <div className="block-head">
                              <div className="row-center row-gap-3">
                                <SettingsIcon><Type size={14} className="t-accent" /></SettingsIcon>
                                <span className="t-label">
                                  {dict.settings.appearance.fontsLabel}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={handleOpenFontsFolder}
                                className="btn btn--secondary btn--sm"
                                style={optionResetBtnStyle}
                                title={dict.settings.appearance.openFontsFolderTooltip}
                                >
                                <FolderOpen size={13} className="t-accent" />
                              </button>
                            </div>

                            <div className="custom-scrollbar" style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", flex: 1, overflowY: "auto", paddingRight: "var(--space-2)" }}>
                              {UI_FONT_PRESETS.map((fontPreset) => {
                                const isSel = uiFont === fontPreset.id;
                                return (
                                  <button
                                    key={fontPreset.id}
                                    className={`ui-font-choice${isSel ? " ui-font-choice--active" : ""}`}
                                    type="button"
                                    onClick={() => {
                                      setUiFont(fontPreset.id);
                                      saveUiFont(fontPreset.id);
                                    }}
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      padding: "6px 8px",
                                      borderRadius: "var(--radius-control)",
                            border: isSel ? "1px solid var(--selection-frame)" : "1px solid rgba(255, 255, 255, 0.06)",
                                      background: isSel ? "rgba(var(--accent-rgb, 127, 199, 255), 0.16)" : "rgba(255, 255, 255, 0.03)",
                                      color: isSel ? "var(--text-primary)" : "var(--text-secondary)",
                                      boxShadow: isSel
                                        ? "var(--selection-shadow)"
                                        : "none",
                                      cursor: "pointer",
                                      fontFamily: `var(--font-${fontPreset.id})`,
                                      transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
                                      flexShrink: 0,
                                    }}
                                    >
                                    <span className="t-sub">{fontPreset.id === "system" ? dict.settings.appearance.fontSystemLabel : fontPreset.label}</span>
                                    <span style={{ fontSize: "var(--fs-2xs)", color: isSel ? "var(--accent-text)" : "var(--text-muted)", fontWeight: 700 }}>Aa</span>
                                  </button>
                                );
                              })}

                              {customFonts.length> 0 && (
                                <>
                                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", margin: "6px 0 2px 0" }}>
                                    <div style={{ height: 1, flex: 1, background: "var(--surface-level-3-hover)" }} />
                                    <span style={{ fontSize: "var(--fs-2xs)", fontWeight: 600, color: "var(--text-muted)", letterSpacing: "0.5px", textTransform: "uppercase" }}>
                                      {dict.settings.appearance.customFontsDivider}
                                    </span>
                                    <div style={{ height: 1, flex: 1, background: "var(--surface-level-3-hover)" }} />
                                  </div>
                                  {customFonts.map((font) => {
                                    const isSel = uiFont === font.id;
                                    return (
                                    <button
                                      key={font.id}
                                      className={`ui-font-choice${isSel ? " ui-font-choice--active" : ""}`}
                                        type="button"
                                        onClick={() => {
                                          setUiFont(font.id);
                                          saveUiFont(font.id, font.family);
                                        }}
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          padding: "6px 8px",
                                          borderRadius: "var(--radius-control)",
                                      border: isSel ? "1px solid var(--selection-frame)" : "1px solid rgba(255, 255, 255, 0.06)",
                                          background: isSel ? "rgba(var(--accent-rgb, 127, 199, 255), 0.16)" : "rgba(255, 255, 255, 0.03)",
                                          color: isSel ? "var(--text-primary)" : "var(--text-secondary)",
                                          boxShadow: isSel
                                            ? "var(--selection-shadow)"
                                            : "none",
                                          cursor: "pointer",
                                          fontFamily: `'${font.family}', sans-serif`,
                                          transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), box-shadow var(--t-fast) var(--ease-smooth)",
                                          flexShrink: 0,
                                        }}
                                        >
                                        <span
                                          style={{
                                            fontSize: "var(--fs-xs)",
                                            fontWeight: 600,
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                            whiteSpace: "nowrap",
                                            marginRight: "var(--space-3)",
                                          }}
                                          title={font.name}
                                          >
                                          {font.name}
                                        </span>
                                        <span style={{ fontSize: "var(--fs-2xs)", color: isSel ? "var(--accent-text)" : "var(--text-muted)", fontWeight: 700, flexShrink: 0 }}>
                                          Aa
                                        </span>
                                      </button>
                                    );
                                  })}
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>


                      <div className="player-appearance-compact-row">
                        <SettingsWindowCard />
                      </div>
                    </>
                  );
                })()}
              </AccordionSection>

              {/* 2.2 Interface & tab switching animations */}
              <AnimationsSettingsSection
                isOpen={!!openSections["app_animations"]}
                sectionId="app_animations"
                onToggleSection={toggleSection}
                animationsEnabled={animationsEnabled}
                setAnimationsEnabled={setAnimationsEnabled}
              />

              {/* 3. App icon (10 gradient colorways of the L-MPV logo) */}
              <AppIconSettingsSection
                isOpen={!!openSections["app_icon"]}
                sectionId="app_icon"
                onToggleSection={toggleSection}
              />

              {/* 4. Visualization (two inner lists: Heatmap + Audio visualizer) */}
              <VisualizationSettingsSection
                isOpen={!!openSections["app_visualization"]}
                sectionId="app_visualization"
                onToggleSection={toggleSection}
              />

              {/* 6. Control bar button visibility */}
              <AccordionSection
                isOpen={!!openSections["app_control_buttons"]}
                sectionId="app_control_buttons"
                onToggleSection={toggleSection}
                icon={<Eye size={18} />}
                title={dict.settings.appearance.visibilitySection}
                >
                <ControlButtonsSettings
                  visibleButtons={visibleButtons}
                  onVisibilityChange={handleButtonVisibilityChange}
                  seekStepSeconds={seekStepSeconds}
                  onSeekStepChange={handleSeekStepChange}
                  skipOpeningSeconds={skipOpeningSeconds}
                  onSkipOpeningChange={handleSkipOpeningChange}
                />
              </AccordionSection>

              {/* 6. Black-bar ambient lighting (Ambient / AmbiLight) */}
              <AmbientSettingsSection
                isOpen={!!openSections["app_ambient"]}
                sectionId="app_ambient"
                onToggleSection={toggleSection}
                ambientSettings={ambientSettings}
                updateAmbient={updateAmbient}
              />

            </div>
    </>
  );
}
