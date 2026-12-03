import { RotateCcw } from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import { AccordionSection } from "../components/AccordionSection";
import { SettingsIcon } from "../components/SettingsIcon";
import { AppLogoIcon } from "../../modals/update/AppLogoIcon";
import {
  APP_ICON_PRESETS,
  DEFAULT_APP_ICON_VARIANT,
  saveAppIcon,
  useAppIconVariant,
  type AppIconVariantId,
} from "../../../theme/appIcons";

interface AppIconSettingsSectionProps {
  /** Флаг раскрытого состояния аккордеона. */
  isOpen: boolean;
  /** Переключение раскрытия секции. */
  onToggle: () => void;
}

/**
 * Секция выбора градиентной расцветки логотипа приложения во вкладке «Кастом».
 * Предоставляет 10 плавных градиентных вариаций оригинального SVG-логотипа L-MPV
 * с мгновенным обновлением в интерфейсе и в системных окнах (панель задач / Alt+Tab).
 */
export function AppIconSettingsSection({
  isOpen,
  onToggle,
}: AppIconSettingsSectionProps) {
  const { dict } = useTranslation();
  const labels = dict.settings.appearance.appIcon;
  const activeVariant = useAppIconVariant();
  const isDefault = activeVariant === DEFAULT_APP_ICON_VARIANT;
  const activeLabel = labels.variants[activeVariant] || activeVariant;

  const handleSelectVariant = (variantId: AppIconVariantId) => {
    saveAppIcon(variantId);
  };

  return (
    <AccordionSection
      isOpen={isOpen}
      onToggle={onToggle}
      icon={<AppLogoIcon color="currentColor" />}
      title={labels.sectionTitle}
    >
      <div className="theme-card app-icon-card">
        <div className="app-icon-card__header">
          <div className="row-center row-gap-3">
            <SettingsIcon>
              <AppLogoIcon color="currentColor" />
            </SettingsIcon>
            <span className="t-label">{labels.paletteLabel}</span>
          </div>

          <div className="app-icon-card__header-right">
            <button
              type="button"
              onClick={() => handleSelectVariant(DEFAULT_APP_ICON_VARIANT)}
              className="ui-reset-btn"
              data-reset-hidden={isDefault}
              disabled={isDefault}
              tabIndex={isDefault ? -1 : 0}
              aria-label={labels.resetTitle}
              title={labels.resetTitle}
            >
              <RotateCcw size={16} />
            </button>
            <span className="t-label-accent">{activeLabel}</span>
          </div>
        </div>

        <div
          className="app-icon-grid"
          role="radiogroup"
          aria-label={labels.paletteLabel}
        >
          {APP_ICON_PRESETS.map((preset) => {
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
    </AccordionSection>
  );
}
