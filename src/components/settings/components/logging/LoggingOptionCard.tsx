import React from "react";

export interface LoggingOptionCardProps {
  /** Whether the current option is active. */
  checked: boolean;
  /** Whether the button is disabled during an operation. */
  disabled: boolean;
  /** Mode icon. */
  icon: React.ReactNode;
  /** Mode title. */
  title: string;
  /** Explanatory mode description. */
  description: string;
  /** Option selection handler. */
  onSelect: () => void;
  /** Extra content (e.g., custom directory picker). */
  children?: React.ReactNode;
}

/**
 * Accessible radio-selection card for log storage mode with keyboard support.
 */
export const LoggingOptionCard: React.FC<LoggingOptionCardProps> = React.memo(
  ({ checked, disabled, icon, title, description, onSelect, children }) => {
    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelect();
      }
    };

    return (
      <div
        role="radio"
        tabIndex={disabled ? -1 : 0}
        aria-checked={checked}
        aria-disabled={disabled}
        className="system-logging__option"
        data-checked={checked}
        onClick={() => {
          if (!disabled) onSelect();
        }}
        onKeyDown={handleKeyDown}
      >
        <div className="system-logging__option-icon">{icon}</div>
        <div className="system-logging__option-body">
          <span className="system-logging__option-title">{title}</span>
          <span className="system-logging__option-desc">{description}</span>
          {children}
        </div>
      </div>
    );
  },
);

LoggingOptionCard.displayName = "LoggingOptionCard";
