import React from "react";

export interface LoggingOptionCardProps {
  /** Активна ли текущая опция. */
  checked: boolean;
  /** Заблокирована ли кнопка на время операции. */
  disabled: boolean;
  /** Иконка режима. */
  icon: React.ReactNode;
  /** Заголовок режима. */
  title: string;
  /** Поясняющее описание режима. */
  description: string;
  /** Обработчик выбора опции. */
  onSelect: () => void;
  /** Дополнительный контент (например, выбор пользовательского пути). */
  children?: React.ReactNode;
}

/**
 * Доступная карточка радио-выбора режима сохранения логов с поддержкой клавиатуры.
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
