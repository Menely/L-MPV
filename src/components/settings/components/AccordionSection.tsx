import { memo, useCallback, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { SettingsIcon } from "./SettingsIcon";

export interface AccordionSectionProps {
  isOpen: boolean;
  onToggle?: () => void;
  sectionId?: string;
  onToggleSection?: (id: string) => void;
  icon: React.ReactNode;
  title: React.ReactNode;
  badge?: React.ReactNode;
  children: React.ReactNode;
}

export const AccordionSection = memo(function AccordionSection({
  isOpen,
  onToggle,
  sectionId,
  onToggleSection,
  icon,
  title,
  badge,
  children,
}: AccordionSectionProps) {
  const contentId = useId();
  const [hasOpened, setHasOpened] = useState(isOpen);
  if (isOpen && !hasOpened) {
    // Latch synchronously during render so children mount in the same commit as the CSS expand transition.
    setHasOpened(true);
  }

  const handleToggle = useCallback(() => {
    if (onToggleSection && sectionId !== undefined) {
      onToggleSection(sectionId);
      return;
    }
    onToggle?.();
  }, [onToggle, onToggleSection, sectionId]);

  return (
    <div className={`settings-accordion ${isOpen ? "settings-accordion--open" : ""}`}>
      <button
        type="button"
        className="settings-accordion__header"
        onClick={handleToggle}
        aria-expanded={isOpen}
        aria-controls={contentId}
        >
        <div className="settings-accordion__title">
          <span className="settings-accordion__icon"><SettingsIcon section>{icon}</SettingsIcon></span>
          <span className="settings-accordion__label">{title}</span>
          {badge}
        </div>
        <ChevronDown size={18} className="settings-accordion__chevron" aria-hidden />
      </button>
      <div
        id={contentId}
        className="settings-accordion__collapse"
        aria-hidden={!isOpen}
        inert={!isOpen}
        >
        <div className="settings-accordion__inner">
          <div className="settings-accordion__body">
            {(isOpen || hasOpened) ? children : null}
          </div>
        </div>
      </div>
    </div>
  );
});
