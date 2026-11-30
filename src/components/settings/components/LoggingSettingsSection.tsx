import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  ScrollText,
  FolderOpen,
  AlertTriangle,
  CheckCircle2,
  HardDrive,
  User,
  Folder,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { RefreshMorphIcon } from "../../common/RefreshMorphIcon";
import { AccordionSection } from "./AccordionSection";
import { LoggingWarningBanner } from "./logging/LoggingWarningBanner";
import { LoggingOptionCard } from "./logging/LoggingOptionCard";
import { useTranslation } from "../../../i18n/LanguageContext";
import {
  type LoggingStatus,
  type LoggingMode,
  getLoggingStatus,
  setLoggingConfig,
  openLogsFolder,
} from "../lib/loggingSettings";

export interface LoggingSettingsSectionProps {
  /** Открыта ли секция аккордеона. */
  open: boolean;
  /** Функция переключения состояния секции. */
  onToggle: () => void;
}

/**
 * Секция управления расположением и отказоустойчивостью лог-файлов плеера (error.log и mpv.log).
 * Гарантирует отсутствие гонок состояний и утечек при быстром переключении или закрытии настроек.
 */
export const LoggingSettingsSection: React.FC<LoggingSettingsSectionProps> = React.memo(
  ({ open: isOpen, onToggle }) => {
    const { dict } = useTranslation();
    const l = dict.settings.logging;

    const [status, setStatus] = useState<LoggingStatus | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [isUpdating, setIsUpdating] = useState<boolean>(false);
    const [actionMessage, setActionMessage] = useState<string | null>(null);

    const isMountedRef = useRef<boolean>(true);
    const requestSeqRef = useRef<number>(0);

    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
      };
    }, []);

    const loadStatus = useCallback(async () => {
      const seq = ++requestSeqRef.current;
      setIsLoading(true);
      try {
        const data = await getLoggingStatus();
        if (!isMountedRef.current || seq !== requestSeqRef.current) return;
        setStatus(data);
      } catch (e) {
        if (!isMountedRef.current || seq !== requestSeqRef.current) return;
        console.error("[L-MPV] Ошибка получения статуса логирования:", e);
      } finally {
        if (isMountedRef.current && seq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    }, []);

    useEffect(() => {
      void loadStatus();
    }, [loadStatus]);

    const applyLoggingMode = useCallback(
      async (mode: LoggingMode, customPath?: string) => {
        const seq = ++requestSeqRef.current;
        setIsUpdating(true);
        setActionMessage(null);
        try {
          const updated = await setLoggingConfig(mode, customPath);
          if (!isMountedRef.current || seq !== requestSeqRef.current) return;
          setStatus(updated);
        } catch (err) {
          if (!isMountedRef.current || seq !== requestSeqRef.current) return;
          setActionMessage(String(err));
        } finally {
          if (isMountedRef.current && seq === requestSeqRef.current) {
            setIsUpdating(false);
          }
        }
      },
      [],
    );

    const handleModeSelect = useCallback(
      async (newMode: LoggingMode) => {
        if (isUpdating || (status?.configured_mode === newMode && newMode !== "custom")) {
          return;
        }
        let customPath = status?.configured_custom_path ?? undefined;
        if (newMode === "custom" && !customPath) {
          try {
            const selected = await open({
              directory: true,
              multiple: false,
              title: l.pickFolderTitle,
            });
            if (!isMountedRef.current || !selected || typeof selected !== "string") return;
            customPath = selected;
          } catch (err) {
            if (isMountedRef.current) setActionMessage(String(err));
            return;
          }
        }
        await applyLoggingMode(newMode, customPath);
      },
      [applyLoggingMode, isUpdating, l.pickFolderTitle, status],
    );

    const handlePickCustomFolder = useCallback(async () => {
      if (isUpdating) return;
      try {
        const selected = await open({
          directory: true,
          multiple: false,
          title: l.pickFolderTitle,
          defaultPath: status?.configured_custom_path || undefined,
        });
        if (!isMountedRef.current || !selected || typeof selected !== "string") return;
        await applyLoggingMode("custom", selected);
      } catch (err) {
        if (isMountedRef.current) setActionMessage(String(err));
      }
    }, [applyLoggingMode, isUpdating, l.pickFolderTitle, status]);

    const handleOpenFolder = useCallback(async () => {
      try {
        await openLogsFolder();
      } catch (err) {
        if (isMountedRef.current) setActionMessage(String(err));
      }
    }, []);

    const badge = status ? (
      status.is_fallback_active ? (
        <span className="system-settings__badge system-settings__badge--warn" title={l.statusFallbackWarning}>
          <AlertTriangle size={11} aria-hidden />
          Fallback
        </span>
      ) : (
        <span className="system-settings__badge system-settings__badge--accent" data-active="true">
          <CheckCircle2 size={11} aria-hidden />
          {status.configured_mode === "portable"
            ? "Portable"
            : status.configured_mode === "appdata"
              ? "AppData"
              : "Custom"}
        </span>
      )
    ) : undefined;

    return (
      <AccordionSection
        isOpen={isOpen}
        onToggle={onToggle}
        icon={<ScrollText size={16} />}
        title={l.title}
        badge={badge}
      >
        <div className="system-logging">
          <p className="system-settings__description">{l.desc}</p>

          {status && (status.is_fallback_active || !status.is_target_writable) && (
            <LoggingWarningBanner
              title={l.statusFallbackWarning}
              reasonLabel={l.reasonLabel}
              errorReason={status.error_reason}
              actionLabel={l.actionLabel}
              recommendedAction={status.recommended_action}
              fallbackNotice={l.fallbackNotice}
            />
          )}

          <div className="system-logging__options" role="radiogroup" aria-label={l.title}>
            <LoggingOptionCard
              checked={status?.configured_mode === "portable"}
              disabled={isUpdating}
              icon={<HardDrive size={16} />}
              title={l.modePortable}
              description={l.modePortableDesc}
              onSelect={() => void handleModeSelect("portable")}
            />
            <LoggingOptionCard
              checked={status?.configured_mode === "appdata"}
              disabled={isUpdating}
              icon={<User size={16} />}
              title={l.modeAppdata}
              description={l.modeAppdataDesc}
              onSelect={() => void handleModeSelect("appdata")}
            />
            <LoggingOptionCard
              checked={status?.configured_mode === "custom"}
              disabled={isUpdating}
              icon={<Folder size={16} />}
              title={l.modeCustom}
              description={l.modeCustomDesc}
              onSelect={() => void handleModeSelect("custom")}
            >
              {status?.configured_mode === "custom" && (
                <div className="system-logging__custom-row" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="text"
                    readOnly
                    className="system-logging__custom-input"
                    value={status.configured_custom_path || ""}
                    placeholder={l.pickFolderTitle}
                  />
                  <button
                    type="button"
                    className="settings-action-btn settings-action-btn--secondary"
                    onClick={() => void handlePickCustomFolder()}
                    disabled={isUpdating}
                  >
                    <FolderOpen size={13} aria-hidden />
                    {l.btnBrowse}
                  </button>
                </div>
              )}
            </LoggingOptionCard>
          </div>

          <div className="system-logging__footer">
            <div className="system-logging__current-dir">
              <span className="system-logging__dir-label">{l.currentActiveDir}</span>
              <code className="system-logging__dir-code" title={status?.active_directory}>
                {status?.active_directory || "…"}
              </code>
            </div>

            <div className="system-settings__actions">
              <button
                type="button"
                className="settings-action-btn settings-action-btn--primary"
                onClick={() => void handleOpenFolder()}
                disabled={!status}
              >
                <FolderOpen size={14} aria-hidden />
                <span>{l.btnOpenLogsFolder}</span>
              </button>

              <button
                type="button"
                className="settings-action-btn settings-action-btn--secondary"
                onClick={() => void loadStatus()}
                disabled={isLoading || isUpdating}
              >
                <RefreshMorphIcon size={14} spinning={isLoading || isUpdating} />
                <span>{l.btnRefreshStatus}</span>
              </button>
            </div>

            {actionMessage && (
              <p className="system-settings__message system-settings__message--error" role="alert">
                {actionMessage}
              </p>
            )}
          </div>
        </div>
      </AccordionSection>
    );
  },
);

LoggingSettingsSection.displayName = "LoggingSettingsSection";
