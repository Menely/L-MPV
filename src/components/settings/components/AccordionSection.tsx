import { memo, useCallback, useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { isFeatureMotionAllowed } from "../../../utils/animationUtils";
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
  const [isRestingClosed, setIsRestingClosed] = useState(!isOpen);

  useEffect(() => {
    if (isOpen) {
      if (!hasOpened) {
        setHasOpened(true);
      }
      if (isRestingClosed) {
        setIsRestingClosed(false);
      }
      return;
    }

    if (!hasOpened || isRestingClosed) {
      return;
    }

    if (!isFeatureMotionAllowed("surfaces")) {
      setIsRestingClosed(true);
      return;
    }

    // Fallback in case the parent tab hides before `transitionend` fires.
    const timer = window.setTimeout(() => {
      setIsRestingClosed(true);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [isOpen, hasOpened, isRestingClosed]);

  const handleCollapseTransitionEnd = useCallback(
    (e: React.TransitionEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget && e.propertyName === "grid-template-rows" && !isOpen) {
        setIsRestingClosed(true);
      }
    },
    [isOpen],
  );

  const handleToggle = useCallback(() => {
    if (onToggleSection && sectionId !== undefined) {
      onToggleSection(sectionId);
      return;
    }
    onToggle?.();
  }, [onToggle, onToggleSection, sectionId]);

  const shouldRenderChildren = isOpen || hasOpened;
  const applyRestingHidden = !isOpen && isRestingClosed;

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
          <span className="settings-accordion__icon">
            <SettingsIcon section>{icon}</SettingsIcon>
          </span>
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
        onTransitionEnd={handleCollapseTransitionEnd}
      >
        <div className="settings-accordion__inner">
          <div
            data-lg-mutation="scroll" className={`settings-accordion__body${
              applyRestingHidden ? " settings-accordion__body--resting-closed" : ""
            }`}
          >
            {shouldRenderChildren ? children : null}
          </div>
        </div>
      </div>
    </div>
  );
});
