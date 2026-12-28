import { memo } from "react";
import {
  Layers,
  MonitorPlay,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import {
  ANIMATION_TOGGLE_KEYS,
  areAnimationPreferencesEqual,
  DEFAULT_ANIMATION_PREFERENCES,
  DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE,
  DEFAULT_SURFACE_ANIMATION_STYLE,
  DEFAULT_TAB_ANIMATION_STYLE,
  resetAnimationPreferences,
  resetAnimationToggles,
  setAnimationsEnabled as applyAnimationsEnabledToDom,
  updateAnimationPreferences,
  type AnimationToggleKey,
  type EmptyScreenAnimationStyle,
  type SurfaceAnimationStyle,
  type TabAnimationStyle,
} from "../../../utils/animationUtils";
import { SelectionRail } from "../../motion/SelectionRail";
import { useAnimationPreferences } from "../../motion/useAnimationPreferences";
import { AppearanceSetting } from "../appearance/AppearanceSetting";
import { AccordionSection } from "../components/AccordionSection";
import { SettingsIcon } from "../components/SettingsIcon";

interface AnimationsSettingsSectionProps {
  /** Accordion expanded state flag. */
  isOpen: boolean;
  sectionId?: string;
  onToggleSection?: (id: string) => void;
  /** Master flag enabling interface animations. */
  animationsEnabled: boolean;
  /** Local settings state setter. */
  setAnimationsEnabled: (enabled: boolean) => void;
}

const ORDERED_TOGGLE_KEYS: ReadonlyArray<AnimationToggleKey> = [
  "hoverRail",
  "volumeRibbon",
  "iconMorph",
  "seekRuler",
  "rollingDigits",
  "timelinePulse",
  "liquidProgress",
  "screenshotFlight",
  "dataCharts",
  "hudToast",
];

/**
 * Ergonomic, zero-layout-shift "Animations" settings section:
 * 1. Master switch card (`On` / `Off`) + full reset slot.
 * 2. Multi-variation animation styles (`Off` + presets for Tabs, Surfaces, Start Screen).
 * 3. Balanced 2-column grid of single-variant effect switches (`On` / `Off`).
 */
export const AnimationsSettingsSection = memo(function AnimationsSettingsSection({
  isOpen,
  sectionId,
  onToggleSection,
  animationsEnabled,
  setAnimationsEnabled,
}: AnimationsSettingsSectionProps) {
  const { dict } = useTranslation();
  const labels = dict.settings.appearance;
  const prefs = useAnimationPreferences();

  const handleToggleMaster = (enabled: boolean) => {
    setAnimationsEnabled(enabled);
    applyAnimationsEnabledToDom(enabled);
  };

  const handleResetAll = () => {
    setAnimationsEnabled(true);
    applyAnimationsEnabledToDom(true);
    resetAnimationPreferences();
  };

  const handleSelectTabStyle = (tabStyle: TabAnimationStyle) => {
    if (!animationsEnabled) return;
    updateAnimationPreferences({ tabStyle });
  };

  const handleSelectSurfaceStyle = (surfaceStyle: SurfaceAnimationStyle) => {
    if (!animationsEnabled) return;
    updateAnimationPreferences({ surfaceStyle });
  };

  const handleSelectEmptyScreenStyle = (emptyScreenStyle: EmptyScreenAnimationStyle) => {
    if (!animationsEnabled) return;
    updateAnimationPreferences({ emptyScreenStyle });
  };

  const handleToggleFeature = (key: AnimationToggleKey) => {
    if (!animationsEnabled) return;
    updateAnimationPreferences({ [key]: !prefs[key] });
  };

  const tabOptions: ReadonlyArray<{ id: TabAnimationStyle; label: string }> = [
    { id: "off", label: labels.tabAnimationOff },
    { id: "slide", label: labels.tabAnimationSlide },
    { id: "gooey", label: labels.tabAnimationGooey },
    { id: "rubber", label: labels.tabAnimationRubber },
  ];

  const surfaceOptions: ReadonlyArray<{ id: SurfaceAnimationStyle; label: string }> = [
    { id: "off", label: labels.surfaceAnimationOff },
    { id: "slide", label: labels.surfaceAnimationSlide },
    { id: "fade", label: labels.surfaceAnimationFade },
  ];

  const emptyScreenOptions: ReadonlyArray<{ id: EmptyScreenAnimationStyle; label: string }> = [
    { id: "off", label: labels.emptyScreenAnimationOff },
    { id: "full", label: labels.emptyScreenAnimationFull },
    { id: "grid", label: labels.emptyScreenAnimationGrid },
    { id: "logo", label: labels.emptyScreenAnimationLogo },
  ];

  const anyPrefsChanged = !areAnimationPreferencesEqual(prefs, DEFAULT_ANIMATION_PREFERENCES);
  const masterResetVisible = !animationsEnabled || anyPrefsChanged;
  const togglesChanged = ANIMATION_TOGGLE_KEYS.some((key) => !prefs[key]);

  return (
    <AccordionSection
      isOpen={isOpen}
      sectionId={sectionId}
      onToggleSection={onToggleSection}
      icon={<Zap size={18} />}
      title={labels.animationsSection}
    >
      <div className="animations-section-stack">
        {/* Card 1: Global master switch */}
        <div className="option-card animations-card animations-card--master">
          <div className="animations-card__master">
            <div className="animations-card__master-info">
              <SettingsIcon>
                <Zap size={16} />
              </SettingsIcon>
              <span className="t-label">{labels.animationsMasterTitle}</span>
            </div>

            <div className="animations-card__master-controls">
              <button
                type="button"
                className="ui-reset-btn"
                data-reset-hidden={!masterResetVisible}
                tabIndex={masterResetVisible ? 0 : -1}
                disabled={!masterResetVisible}
                aria-label={labels.resetAnimations}
                onClick={handleResetAll}
              >
                <RotateCcw size={16} />
              </button>
              <SelectionRail
                activeKey={animationsEnabled ? "on" : "off"}
                className="animations-master-toggle"
                role="group"
                aria-label={labels.animationsMasterTitle}
              >
                <button
                  type="button"
                  className={`compact-segment-btn animations-segment-btn${
                    animationsEnabled ? " compact-segment-btn--active" : ""
                  }`}
                  aria-pressed={animationsEnabled}
                  onClick={() => handleToggleMaster(true)}
                >
                  {labels.animationsOn}
                </button>
                <button
                  type="button"
                  className={`compact-segment-btn animations-segment-btn${
                    !animationsEnabled ? " compact-segment-btn--active" : ""
                  }`}
                  aria-pressed={!animationsEnabled}
                  onClick={() => handleToggleMaster(false)}
                >
                  {labels.animationsOff}
                </button>
              </SelectionRail>
            </div>
          </div>
        </div>

        {/* Card 2: Multi-variation style selectors */}
        <div
          className="option-card animations-card animations-card--styles"
          data-disabled={!animationsEnabled ? "true" : undefined}
        >
          <AppearanceSetting
            title={labels.tabAnimationTitle}
            icon={<Sparkles size={16} />}
            resetTitle={labels.resetTabAnimation}
            changed={animationsEnabled && prefs.tabStyle !== DEFAULT_TAB_ANIMATION_STYLE}
            onReset={() => handleSelectTabStyle(DEFAULT_TAB_ANIMATION_STYLE)}
          >
            <SelectionRail
              activeKey={prefs.tabStyle}
              className="animations-style-grid animations-style-grid--4"
              role="group"
              aria-label={labels.tabAnimationTitle}
            >
              {tabOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={!animationsEnabled}
                  aria-pressed={prefs.tabStyle === option.id}
                  className={`compact-segment-btn animations-segment-btn${
                    prefs.tabStyle === option.id ? " compact-segment-btn--active" : ""
                  }`}
                  onClick={() => handleSelectTabStyle(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </SelectionRail>
          </AppearanceSetting>

          <div className="animations-card__divider" />

          <AppearanceSetting
            title={labels.surfaceAnimationTitle}
            icon={<Layers size={16} />}
            resetTitle={labels.resetSurfaceAnimation}
            changed={animationsEnabled && prefs.surfaceStyle !== DEFAULT_SURFACE_ANIMATION_STYLE}
            onReset={() => handleSelectSurfaceStyle(DEFAULT_SURFACE_ANIMATION_STYLE)}
          >
            <SelectionRail
              activeKey={prefs.surfaceStyle}
              className="animations-style-grid animations-style-grid--3"
              role="group"
              aria-label={labels.surfaceAnimationTitle}
            >
              {surfaceOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={!animationsEnabled}
                  aria-pressed={prefs.surfaceStyle === option.id}
                  className={`compact-segment-btn animations-segment-btn${
                    prefs.surfaceStyle === option.id ? " compact-segment-btn--active" : ""
                  }`}
                  onClick={() => handleSelectSurfaceStyle(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </SelectionRail>
          </AppearanceSetting>

          <div className="animations-card__divider" />

          <AppearanceSetting
            title={labels.emptyScreenAnimationTitle}
            icon={<MonitorPlay size={16} />}
            resetTitle={labels.resetEmptyScreenAnimation}
            changed={
              animationsEnabled && prefs.emptyScreenStyle !== DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE
            }
            onReset={() => handleSelectEmptyScreenStyle(DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE)}
          >
            <SelectionRail
              activeKey={prefs.emptyScreenStyle}
              className="animations-style-grid animations-style-grid--4"
              role="group"
              aria-label={labels.emptyScreenAnimationTitle}
            >
              {emptyScreenOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={!animationsEnabled}
                  aria-pressed={prefs.emptyScreenStyle === option.id}
                  className={`compact-segment-btn animations-segment-btn${
                    prefs.emptyScreenStyle === option.id ? " compact-segment-btn--active" : ""
                  }`}
                  onClick={() => handleSelectEmptyScreenStyle(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </SelectionRail>
          </AppearanceSetting>
        </div>

        {/* Card 3: Individual single-variant effect switches */}
        <div
          className="option-card animations-card animations-card--toggles"
          data-disabled={!animationsEnabled ? "true" : undefined}
        >
          <AppearanceSetting
            title={labels.individualAnimationsTitle}
            icon={<SlidersHorizontal size={16} />}
            resetTitle={labels.resetIndividualAnimations}
            changed={animationsEnabled && togglesChanged}
            onReset={() => {
              if (!animationsEnabled) return;
              resetAnimationToggles();
            }}
          >
            <div
              className="animations-toggles-grid"
              role="group"
              aria-label={labels.individualAnimationsTitle}
            >
              {ORDERED_TOGGLE_KEYS.map((key) => {
                const enabled = prefs[key];
                return (
                  <button
                    key={key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    disabled={!animationsEnabled}
                    className="animations-toggle-item"
                    onClick={() => handleToggleFeature(key)}
                  >
                    <span className="animations-toggle-item__label">
                      {labels.animationToggles[key]}
                    </span>
                    <span className="animations-switch" aria-hidden="true">
                      <span className="animations-switch__thumb" />
                    </span>
                  </button>
                );
              })}
            </div>
          </AppearanceSetting>
        </div>
      </div>
    </AccordionSection>
  );
});
