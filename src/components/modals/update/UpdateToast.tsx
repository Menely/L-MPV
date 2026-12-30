import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React, { useState, useEffect } from "react";
import { X, AlertCircle } from "lucide-react";
import { RefreshMorphIcon } from "../../common/RefreshMorphIcon";
import { useSurfaceDismiss } from "../../motion/useSurfaceDismiss";
import { MotionSurface } from "../../motion/MotionSurface";
import { useTranslation } from "../../../i18n/LanguageContext";
import {
  ControlBarStyle,
  getSavedControlBarStyle,
} from "../../../theme/controlBarStyle";
import type { AppUpdaterController } from "../../../hooks/useAppUpdater";
import { LiquidProgressFill } from "../../common/LiquidProgressFill";
import { AppLogoIcon } from "./AppLogoIcon";
import { UpdateInfo, formatBytes, normalizeVersion } from "./updateTypes";

interface UpdateToastProps {
  updateInfo: UpdateInfo;
  updater: AppUpdaterController;
  onOpenModal: () => void;
  onClose: () => void;
}

/**
 * Compact auto-update toast in the bottom-right corner
 * (notification -> background download in place -> ready to restart).
 * Supports both classic styles and the "Capsule" island design.
 */
export const UpdateToast: React.FC<UpdateToastProps> = ({
  updateInfo,
  updater,
  onOpenModal,
  onClose,
}) => {
  const { dict, locale } = useTranslation();
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle()
  );
  const isCapsule = controlBarStyle === "capsule";

  useEffect(() => {
    const syncStyle = () => setControlBarStyle(getSavedControlBarStyle());
    window.addEventListener("l-mpv-settings-changed", syncStyle);
    window.addEventListener("l-mpv-control-bar-style-changed", syncStyle);
    window.addEventListener("l-mpv-player-theme-changed", syncStyle);
    window.addEventListener("storage", syncStyle);
    return () => {
      window.removeEventListener("l-mpv-settings-changed", syncStyle);
      window.removeEventListener("l-mpv-control-bar-style-changed", syncStyle);
      window.removeEventListener("l-mpv-player-theme-changed", syncStyle);
      window.removeEventListener("storage", syncStyle);
    };
  }, []);

  const handleDismiss = () => {
    if (updater.phase === "error") {
      updater.clearError();
    }
    onClose();
  };

  const { handleClose } = useSurfaceDismiss({
    onClose: handleDismiss,
    closeOnEscape: true,
  });

  const currentVersion = normalizeVersion(updateInfo.current_version);
  const targetVersion = normalizeVersion(
    updater.targetRelease?.latest_version || updateInfo.latest_version
  );
  const versionText = dict.updateModal.toastVersionArrow(
    currentVersion,
    targetVersion
  );

  const isDownloading = updater.phase === "downloading";
  const isReady = updater.phase === "ready" || updater.phase === "restarting";
  const isRestarting = updater.phase === "restarting";
  const isError = updater.phase === "error";

  const titleText = isDownloading
    ? dict.updateModal.toastDownloading
    : isReady
    ? dict.updateModal.toastReadyTitle
    : dict.updateModal.toastTitle;

  const hasKnownTotal = updater.totalBytes > 0;
  const progressRounded = hasKnownTotal ? Math.round(updater.progress) : 0;
  const progressBarWidth = hasKnownTotal
    ? updater.progress
    : updater.downloadedBytes > 0
    ? 100
    : 0;

  const headerInfoContent = (
    <div className="update-toast__title-group">
      <div className="update-toast__icon">
        <AppLogoIcon size={16} />
      </div>
      <div className="update-toast__title-text">
        <div className="update-toast__title">{titleText}</div>
        <div className="update-toast__version">{versionText}</div>
      </div>
    </div>
  );

  const closeButton = (
    <button
      type="button"
      className="update-toast__close"
      onClick={handleClose}
      aria-label={dict.updateModal.toastClose}
    >
      <X size={15} strokeWidth={2.4} />
    </button>
  );

  const bodyContent = isDownloading ? (
    <div className="update-toast__progress">
      <div className="update-toast__progress-track">
        <LiquidProgressFill
          progress={progressBarWidth}
          status="running"
          className="track-liquid-fill--vivid"
        />
        <div className="update-toast__progress-overlay">
          <span className="update-toast__progress-bytes">
            {hasKnownTotal
              ? `${formatBytes(updater.downloadedBytes, locale)} / ${formatBytes(
                  updater.totalBytes,
                  locale
                )}`
              : updater.downloadedBytes > 0
              ? formatBytes(updater.downloadedBytes, locale)
              : dict.updateModal.downloading}
          </span>
          {hasKnownTotal && (
            <span className="update-toast__progress-pct">{progressRounded}%</span>
          )}
        </div>
      </div>
    </div>
  ) : isReady ? (
    <div className="update-toast__hint">{dict.updateModal.toastReadyHint}</div>
  ) : isError && updater.errorMessage ? (
    <div className="update-toast__error">
      <AlertCircle size={14} className="no-shrink" style={{ marginTop: 1 }} />
      <span>{updater.errorMessage}</span>
    </div>
  ) : null;

  const actionsContent = isDownloading ? (
    <div className="update-toast__actions update-toast__actions--single">
      <button
        type="button"
        className="update-toast__btn update-toast__btn--secondary"
        onClick={onOpenModal}
      >
        {dict.updateModal.toastChangelog}
      </button>
    </div>
  ) : isReady ? (
    <div className="update-toast__actions">
      <button
        type="button"
        className="update-toast__btn update-toast__btn--secondary"
        onClick={handleClose}
        disabled={isRestarting}
      >
        {dict.updateModal.toastLater}
      </button>
      <button
        type="button"
        className="update-toast__btn update-toast__btn--primary"
        onClick={() => void updater.restartToApply()}
        disabled={isRestarting}
      >
        <RefreshMorphIcon size={13} spinning={isRestarting} />
        <span>{dict.updateModal.toastRestart}</span>
      </button>
    </div>
  ) : (
    <div className="update-toast__actions">
      <button
        type="button"
        className="update-toast__btn update-toast__btn--secondary"
        onClick={onOpenModal}
      >
        {dict.updateModal.toastChangelog}
      </button>
      <button
        type="button"
        className="update-toast__btn update-toast__btn--primary"
        onClick={() =>
          void updater.startBackgroundUpdate(updater.targetRelease || updateInfo)
        }
      >
        {dict.updateModal.toastQuickInstall}
      </button>
    </div>
  );

  if (isCapsule) {
    return (
      <MotionSurface kind="popover" className="update-toast update-toast--capsule">
        <div className="update-toast__capsule-header">
          <div {...glassSurface("update-toast")} className="update-toast__island update-toast__island--info">
            {headerInfoContent}
          </div>
          <div {...glassSurface("update-toast")} className="update-toast__island update-toast__island--close">
            {closeButton}
          </div>
        </div>

        {bodyContent && (
          <div {...glassSurface("update-toast")} className="update-toast__island update-toast__island--body">
            {bodyContent}
          </div>
        )}

        <div {...glassSurface("update-toast")} className="update-toast__island update-toast__island--actions">
          {actionsContent}
        </div>
      </MotionSurface>
    );
  }

  return (
    <MotionSurface kind="popover" {...glassSurface(!isCapsule && "update-toast")} className={`update-toast update-toast--${controlBarStyle}`}>
      <div className="update-toast__header">
        {headerInfoContent}
        {closeButton}
      </div>

      {bodyContent}
      {actionsContent}
    </MotionSurface>
  );
};
