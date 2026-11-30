import React from "react";
import { AlertTriangle } from "lucide-react";

export interface LoggingWarningBannerProps {
  /** Заголовок предупреждения. */
  title: string;
  /** Метка для причины сбоя. */
  reasonLabel: string;
  /** Описание причины недоступности целевого каталога. */
  errorReason: string | null;
  /** Метка для рекомендации. */
  actionLabel: string;
  /** Пошаговая рекомендация для пользователя. */
  recommendedAction: string | null;
  /** Текст уведомления об автоматическом перенаправлении. */
  fallbackNotice: string;
}

/**
 * Предупреждающий баннер о невозможности записи логов в выбранный каталог
 * с отображением причины и конкретной инструкции по исправлению.
 */
export const LoggingWarningBanner: React.FC<LoggingWarningBannerProps> = React.memo(
  ({ title, reasonLabel, errorReason, actionLabel, recommendedAction, fallbackNotice }) => (
    <div className="system-logging__warning" role="alert">
      <div className="system-logging__warning-head">
        <AlertTriangle size={18} className="system-logging__warning-icon" aria-hidden />
        <strong>{title}</strong>
      </div>
      {errorReason && (
        <div className="system-logging__warning-item">
          <span className="system-logging__warning-label">{reasonLabel}</span>
          <span className="system-logging__warning-text">{errorReason}</span>
        </div>
      )}
      {recommendedAction && (
        <div className="system-logging__warning-item">
          <span className="system-logging__warning-label">{actionLabel}</span>
          <span className="system-logging__warning-text">{recommendedAction}</span>
        </div>
      )}
      <div className="system-logging__warning-fallback">{fallbackNotice}</div>
    </div>
  ),
);

LoggingWarningBanner.displayName = "LoggingWarningBanner";
