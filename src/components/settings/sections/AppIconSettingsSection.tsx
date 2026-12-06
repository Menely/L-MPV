import { memo } from "react";
import { useTranslation } from "../../../i18n/LanguageContext";
import { AccordionSection } from "../components/AccordionSection";
import { AppLogoIcon } from "../../modals/update/AppLogoIcon";
import {
  APP_ICON_GRADIENT_PRESETS,
  APP_ICON_SOLID_PRESETS,
  saveAppIcon,
  useAppIconVariant,
  type AppIconVariantId,
} from "../../../theme/appIcons";

interface AppIconSettingsSectionProps {
  /** Флаг раскрытого состояния аккордеона. */
  isOpen: boolean;
  /** Переключение раскрытия секции. */
  onToggle?: () => void;
  sectionId?: string;
  onToggleSection?: (id: string) => void;
}

/**
 * Секция выбора расцветки логотипа приложения во вкладке «Кастом».
 * Выводит две отдельные карточки (10 градиентных и 10 однотонных вариаций логотипа L-MPV)
 * с обновлением в интерфейсе, окнах Windows (панель задач / Alt+Tab), ассоциациях и `.exe`.
 */
export const AppIconSettingsSection = memo(function AppIconSettingsSection({
  isOpen,
  onToggle,
  sectionId,
  onToggleSection,
}: AppIconSettingsSectionProps) {
  const { dict } = useTranslation();
  const labels = dict.settings.appearance.appIcon;
  const activeVariant = useAppIconVariant();

  const groups = [
    { id: "gradients", title: labels.gradientsGroup, presets: APP_ICON_GRADIENT_PRESETS },
    { id: "solids", title: labels.solidsGroup, presets: APP_ICON_SOLID_PRESETS },
  ];

  const handleSelectVariant = (variantId: AppIconVariantId) => {
    saveAppIcon(variantId);
  };

  return (
    <AccordionSection
      isOpen={isOpen}
      onToggle={onToggle}
      sectionId={sectionId}
      onToggleSection={onToggleSection}
      icon={<AppLogoIcon color="currentColor" />}
      title={labels.sectionTitle}
    >
      <div
        className="app-icon-cards"
        role="radiogroup"
        aria-label={labels.sectionTitle}
      >
        {groups.map((group) => (
          <div key={group.id} className="theme-card app-icon-card">
            <span className="t-label">{group.title}</span>
            <div className="app-icon-grid">
              {group.presets.map((preset) => {
                const isSelected = activeVariant === preset.id;
                const variantName = labels.variants[preset.id] || preset.id;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    aria-label={variantName}
                    className={`app-icon-option${isSelected ? " app-icon-option--active" : ""}`}
                    onClick={() => handleSelectVariant(preset.id)}
                  >
                    <AppLogoIcon size={44} variant={preset.id} />
                    <span className="app-icon-option__label">{variantName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </AccordionSection>
  );
});
