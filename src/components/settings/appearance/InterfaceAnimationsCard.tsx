import { Zap } from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import { SelectionRail } from "../../motion/SelectionRail";
import { setAnimationsEnabled as applyAnimationsEnabledToDom } from "../../../utils/animationUtils";
import { AppearanceSetting } from "./AppearanceSetting";

interface InterfaceAnimationsCardProps {
  /** Флаг включения плавных анимаций интерфейса. */
  animationsEnabled: boolean;
  /** Сеттер локального состояния настроек. */
  setAnimationsEnabled: (enabled: boolean) => void;
}

/**
 * Компактная карточка переключения плавных анимаций интерфейса внутри блока «Настройки интерфейса».
 * Намеренно не содержит развернутой текстовой подсказки, сохраняя единую геометрию с SettingsWindowCard.
 */
export function InterfaceAnimationsCard({
  animationsEnabled,
  setAnimationsEnabled,
}: InterfaceAnimationsCardProps) {
  const { dict } = useTranslation();
  const labels = dict.settings.appearance;
  const activeKey = animationsEnabled ? "on" : "off";

  const handleSelect = (enabled: boolean) => {
    setAnimationsEnabled(enabled);
    applyAnimationsEnabledToDom(enabled);
  };

  return (
    <div className="option-card player-appearance-window">
      <AppearanceSetting
        title={labels.animationsSection}
        icon={<Zap size={16} />}
        resetTitle={labels.resetAnimations}
        changed={!animationsEnabled}
        onReset={() => handleSelect(true)}
      >
        <SelectionRail
          activeKey={activeKey}
          className="settings-window-compact-grid"
          role="group"
          aria-label={labels.animationsSection}
        >
          <button
            type="button"
            className={`compact-segment-btn${animationsEnabled ? " compact-segment-btn--active" : ""}`}
            aria-pressed={animationsEnabled}
            onClick={() => handleSelect(true)}
          >
            {labels.animationsOn}
          </button>
          <button
            type="button"
            className={`compact-segment-btn${!animationsEnabled ? " compact-segment-btn--active" : ""}`}
            aria-pressed={!animationsEnabled}
            onClick={() => handleSelect(false)}
          >
            {labels.animationsOff}
          </button>
        </SelectionRail>
      </AppearanceSetting>
    </div>
  );
}
