import React from "react";
import { AlertTriangle } from "lucide-react";

export interface LoggingWarningBannerProps {
  /** Warning title. */
  title: string;
  /** Label for the failure reason. */
  reasonLabel: string;
  /** Description of why the target directory is unavailable. */
  errorReason: string | null;
  /** Label for recommendation. */
  actionLabel: string;
  /** Step-by-step recommendation for the user. */
  recommendedAction: string | null;
  /** Notice text about automatic fallback redirection. */
  fallbackNotice: string;
}

/**
 * Warning banner for inability to write logs to the selected directory,
 * displaying the reason and specific remediation instructions.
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
