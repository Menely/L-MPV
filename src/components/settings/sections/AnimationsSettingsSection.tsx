import { memo } from "react";
import { RotateCcw, Sparkles, Zap } from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import {
  DEFAULT_TAB_ANIMATION_STYLE,
  setAnimationsEnabled as applyAnimationsEnabledToDom,
  setTabAnimationStyle,
  type TabAnimationStyle,
} from "../../../utils/animationUtils";
import { SelectionRail } from "../../motion/SelectionRail";
import { useTabAnimationStyle } from "../../motion/useTabAnimationStyle";
import { AppearanceSetting } from "../appearance/AppearanceSetting";
import { AccordionSection } from "../components/AccordionSection";
import { SettingsIcon } from "../components/SettingsIcon";

interface AnimationsSettingsSectionProps {
  /** Accordion expanded state flag. */
  isOpen: boolean;
  sectionId?: string;
  onToggleSection?: (id: string) => void;
  /** Flag enabling smooth interface animations. */
  animationsEnabled: boolean;
  /** Local settings state setter. */
  setAnimationsEnabled: (enabled: boolean) => void;
}

/**
 * Compact collapsible "Animations" section in Appearance settings:
 * - Master toggle (On / Off).
 * - Compact 3-button tab switching selector (`Slide`, `Gooey Nav`, `Rubber Segment`).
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
  const tabStyle = useTabAnimationStyle();

  const handleToggleAnimations = (enabled: boolean) => {
    setAnimationsEnabled(enabled);
    applyAnimationsEnabledToDom(enabled);
  };

  const handleSelectTabStyle = (nextStyle: TabAnimationStyle) => {
    if (!animationsEnabled) return;
    setTabAnimationStyle(nextStyle);
  };

  const tabOptions: ReadonlyArray<{ id: TabAnimationStyle; label: string }> = [
    { id: "slide", label: labels.tabAnimationSlide },
    { id: "gooey", label: labels.tabAnimationGooey },
    { id: "rubber", label: labels.tabAnimationRubber },
  ];

  const masterChanged = !animationsEnabled;

  return (
    <AccordionSection
      isOpen={isOpen}
      sectionId={sectionId}
      onToggleSection={onToggleSection}
      icon={<Zap size={18} />}
      title={labels.animationsSection}
    >
      <div className="option-card animations-card">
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
              data-reset-hidden={!masterChanged}
              tabIndex={masterChanged ? 0 : -1}
              disabled={!masterChanged}
              aria-label={labels.resetAnimations}
              onClick={() => handleToggleAnimations(true)}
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
                className={`compact-segment-btn animations-segment-btn${animationsEnabled ? " compact-segment-btn--active" : ""}`}
                aria-pressed={animationsEnabled}
                onClick={() => handleToggleAnimations(true)}
              >
                {labels.animationsOn}
              </button>
              <button
                type="button"
                className={`compact-segment-btn animations-segment-btn${!animationsEnabled ? " compact-segment-btn--active" : ""}`}
                aria-pressed={!animationsEnabled}
                onClick={() => handleToggleAnimations(false)}
              >
                {labels.animationsOff}
              </button>
            </SelectionRail>
          </div>
        </div>

        <div className="animations-card__divider" />

        <div
          className={`animations-card__tabs${!animationsEnabled ? " animations-card__tabs--disabled" : ""}`}
        >
          <AppearanceSetting
            title={labels.tabAnimationTitle}
            icon={<Sparkles size={16} />}
            resetTitle={labels.resetTabAnimation}
            changed={animationsEnabled && tabStyle !== DEFAULT_TAB_ANIMATION_STYLE}
            onReset={() => handleSelectTabStyle(DEFAULT_TAB_ANIMATION_STYLE)}
          >
            <SelectionRail
              activeKey={tabStyle}
              className="animations-tab-style-grid"
              role="group"
              aria-label={labels.tabAnimationTitle}
            >
              {tabOptions.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={!animationsEnabled}
                  aria-pressed={tabStyle === option.id}
                  className={`compact-segment-btn animations-segment-btn${tabStyle === option.id ? " compact-segment-btn--active" : ""}`}
                  onClick={() => handleSelectTabStyle(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </SelectionRail>

            {!animationsEnabled && (
              <span className="animations-disabled-hint">{labels.tabAnimationDisabledHint}</span>
            )}
          </AppearanceSetting>
        </div>
      </div>
    </AccordionSection>
  );
});
