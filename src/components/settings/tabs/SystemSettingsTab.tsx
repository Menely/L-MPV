import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Braces,
  Check,
  Cpu,
  Download,
  Link2,
  ExternalLink,
  Trash2,
  FileText,
  FolderOpen,
} from "lucide-react";
import { RefreshMorphIcon } from "../../common/RefreshMorphIcon";
import { useTranslation } from "../../../i18n/LanguageContext";

import {
  type SystemDiagnosticsInfo,
  getCachedSystemDiagnostics,
  setCachedSystemDiagnostics,
  loadPreloadedSystemDiagnostics,
  loadContextMenuStatus,
} from "../lib/systemDiagnostics";
export type { SystemDiagnosticsInfo } from "../lib/systemDiagnostics";
import { CacheSettingsSection } from "../components/CacheSettingsSection";
import { SystemDiagnosticsSummary } from "../components/SystemDiagnosticsSummary";
import { AccordionSection } from "../components/AccordionSection";
import "../../../styles/modals/settings/settings-system.css";

/** Отрисовывает вращающийся индикатор загрузки или статичную иконку действия. */
function renderBusyIcon(
  loading: boolean,
  idleIcon: React.ReactElement,
): React.ReactElement {
  return loading ? <RefreshMorphIcon size={14} spinning /> : idleIcon;
}

/**
 * Компактная вкладка «Система»: диагностический дашборд бинарников, DLL,
 * установленных движков ИИ, файловых ассоциаций и контекстного меню Windows Explorer.
 */
export function SystemSettingsTab(): React.ReactElement {
  const { dict, locale } = useTranslation();
  const cachedDiag = getCachedSystemDiagnostics();
  const [diag, setDiag] = useState<SystemDiagnosticsInfo | null>(cachedDiag);
  const [isLoadingDiag, setIsLoadingDiag] = useState<boolean>(!cachedDiag);
  const [isCopied, setIsCopied] = useState<boolean>(false);
  const [isJsonCopied, setIsJsonCopied] = useState<boolean>(false);

  const [integrationLogs, setIntegrationLogs] = useState<string[]>([]);
  const [isRegistering, setIsRegistering] = useState<boolean>(false);
  const [isUnregistering, setIsUnregistering] = useState<boolean>(false);
  const [isContextMenuRegistered, setIsContextMenuRegistered] = useState<boolean | null>(
    () => cachedDiag?.context_menu_registered ?? null
  );
  const [isContextMenuLoading, setIsContextMenuLoading] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jsonCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLinux = useMemo(
    () =>
      Boolean(diag?.os_name?.toLowerCase().includes("linux")) ||
      (typeof navigator !== "undefined" &&
        /Linux/i.test(navigator.userAgent) &&
        !/Windows/i.test(navigator.userAgent)),
    [diag?.os_name],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      if (jsonCopyTimerRef.current) {
        clearTimeout(jsonCopyTimerRef.current);
      }
    };
  }, []);

  const fetchDiagnostics = useCallback(async (force = false) => {
    if (!getCachedSystemDiagnostics() || force) {
      setIsLoadingDiag(true);
    }
    try {
      const data = await loadPreloadedSystemDiagnostics(force);
      if (!isMountedRef.current) return;
      setDiag(setCachedSystemDiagnostics(data));
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs((prev) => [
        ...prev,
        dict.settings.systemFields.diagError(String(e)),
      ]);
    } finally {
      if (isMountedRef.current) {
        setIsLoadingDiag(false);
      }
    }
  }, [dict]);

  const checkContextMenuStatus = useCallback(async () => {
    if (isLinux) return;
    try {
      const reg = await loadContextMenuStatus();
      if (!isMountedRef.current) return;
      setIsContextMenuRegistered(reg);
      setDiag((current) => current ? { ...current, context_menu_registered: reg } : current);
    } catch {
      if (!isMountedRef.current) return;
      setIsContextMenuRegistered(false);
    }
  }, [isLinux]);

  useEffect(() => {
    fetchDiagnostics();
    checkContextMenuStatus();
  }, [fetchDiagnostics, checkContextMenuStatus]);

  const copyReportToClipboard = useCallback(async () => {
    if (!diag) return;
    const vramGb = (diag.gpu_vram_mb / 1024).toFixed(1);
    const report = [
      "========================================",
      `=== L-MPV System Diagnostics Report ===`,
      "========================================",
      `Application: L-MPV v${diag.app_version} (${diag.app_arch})`,
      `Mode: ${diag.is_portable ? "Portable" : "Installed"}`,
      `OS: ${diag.os_name}${diag.os_build ? ` (build ${diag.os_build})` : ""}`,
      `Exe Directory: ${diag.app_exe_dir}${diag.exe_dir_writable === false ? " [READ-ONLY]" : ""}`,
      `WebView2: ${diag.webview2_version || "unknown"}`,
      `Disk: ${diag.disk_free_mb} / ${diag.disk_total_mb} MB free`,
      `Fonts: ${diag.fonts_builtin} built-in / ${diag.fonts_custom} custom`,
      "",
      `[Playback Engine - libmpv]`,
      `Version: ${diag.libmpv_version}`,
      `Available: ${diag.libmpv_available ? "YES" : "NO"}`,
      `vf_animejanai filter: ${diag.libmpv_has_animejanai ? "COMPILED / PRESENT" : "NOT DETECTED"}`,
      `File Path: ${diag.libmpv_path}`,
      "",
      `[Native Utilities]`,
      `FFmpeg: ${diag.ffmpeg_version} (${diag.ffmpeg_available ? "Ready" : "Missing"})`,
      `FFmpeg Path: ${diag.ffmpeg_path}`,
      `MediaInfo: ${diag.mediainfo_version} (${diag.mediainfo_available ? "Ready" : "Missing"})`,
      `MediaInfo Path: ${diag.mediainfo_path}`,
      "",
      `[Installed AI Inference Engines]`,
      `aji Bridge (aji.dll): ${diag.aji_available ? "YES" : "NO"}`,
      `TensorRT 11: ${diag.tensorrt_available ? "Installed" : "NO"}`,
      `DirectML: ${diag.directml_available ? "Installed" : "NO"}`,
      `ONNX Models in models/onnx: ${diag.models_count}`,
      `Compiled TensorRT Engines (.engine): ${diag.compiled_engines_count}`,
      "",
      `[Graphics Hardware (GPU)]`,
      `GPU: ${diag.gpu_name} (${diag.gpu_vendor})`,
      `VRAM: ${diag.gpu_vram_mb} MB (~${vramGb} GB)`,
      `Compute Architecture: ${diag.gpu_sm_arch}`,
      `Recommended AI Backend: ${diag.gpu_recommended_backend}`,
      `TensorRT Acceleration: ${diag.gpu_supports_tensorrt ? "Supported" : "Not supported"}`,
      "",
      ...(isLinux
        ? [
            `[Linux Desktop Integration]`,
            `Desktop Entry / MIME: l-mpv.desktop (xdg-mime)`,
          ]
        : [
            `[Windows Shell Integration]`,
            `Explorer Context Menu ("L-MPV MediaInfo"): ${isContextMenuRegistered ? "Registered" : "Not registered"}`,
          ]),
      "========================================",
    ].join("\n");

    try {
      await navigator.clipboard.writeText(report);
      if (!isMountedRef.current) return;
      setIsCopied(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setIsCopied(false);
        }
      }, 2500);
    } catch {
      if (!isMountedRef.current) return;
      setIntegrationLogs((prev) => [
        ...prev,
        `[ERROR] ${dict.settings.systemFields.copyReportError}`,
      ]);
    }
  }, [diag, isContextMenuRegistered, dict]);

  const handleRegisterFileAssoc = useCallback(async () => {
    setIsRegistering(true);
    try {
      const logs = await invoke<string[]>("register_file_associations", { locale });
      if (!isMountedRef.current) return;
      setIntegrationLogs(logs);
      await checkContextMenuStatus();
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs([dict.settings.integrationFields.errReg(String(e))]);
    } finally {
      if (isMountedRef.current) {
        setIsRegistering(false);
      }
    }
  }, [checkContextMenuStatus, dict, locale]);

  const handleUnregisterFileAssoc = useCallback(async () => {
    setIsUnregistering(true);
    try {
      const logs = await invoke<string[]>("unregister_file_associations", { locale });
      if (!isMountedRef.current) return;
      setIntegrationLogs(logs);
      await checkContextMenuStatus();
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs([dict.settings.integrationFields.errUnreg(String(e))]);
    } finally {
      if (isMountedRef.current) {
        setIsUnregistering(false);
      }
    }
  }, [checkContextMenuStatus, dict, locale]);

  const handleOpenDefaultApps = useCallback(async () => {
    try {
      await invoke("open_default_apps_settings");
      if (!isMountedRef.current) return;
      setIntegrationLogs((prev) => [
        ...prev,
        "[INFO] Windows 'Default Apps' settings opened",
      ]);
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs((prev) => [
        ...prev,
        dict.settings.integrationFields.errOpenSettings(String(e)),
      ]);
    }
  }, [dict]);

  const handleRegisterContextMenu = useCallback(async () => {
    setIsContextMenuLoading(true);
    try {
      const logs = await invoke<string[]>("register_explorer_context_menu", { locale });
      if (!isMountedRef.current) return;
      setIntegrationLogs(logs);
      await checkContextMenuStatus();
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs([dict.settings.integrationFields.errCmenuReg(String(e))]);
    } finally {
      if (isMountedRef.current) {
        setIsContextMenuLoading(false);
      }
    }
  }, [checkContextMenuStatus, dict, locale]);

  const handleUnregisterContextMenu = useCallback(async () => {
    setIsContextMenuLoading(true);
    try {
      const logs = await invoke<string[]>("unregister_explorer_context_menu", { locale });
      if (!isMountedRef.current) return;
      setIntegrationLogs(logs);
      await checkContextMenuStatus();
    } catch (e) {
      if (!isMountedRef.current) return;
      setIntegrationLogs([dict.settings.integrationFields.errCmenuUnreg(String(e))]);
    } finally {
      if (isMountedRef.current) {
        setIsContextMenuLoading(false);
      }
    }
  }, [checkContextMenuStatus, dict, locale]);

  const i = dict.settings.integrationFields;
  const f = dict.settings.systemFields;
  const [openIntegration, setOpenIntegration] = useState<"diagnostics" | "cache" | "files" | "explorer" | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [logFilter, setLogFilter] = useState<"all" | "ok" | "warn" | "error">("all");
  useEffect(() => {
    if (integrationLogs.length > 0) setLogOpen(true);
  }, [integrationLogs]);
  const busy = isRegistering || isUnregistering || isContextMenuLoading;
  const filteredLogs = useMemo(() => {
    if (logFilter === "all") return integrationLogs;
    if (logFilter === "ok") return integrationLogs.filter((line) => line.includes("[OK]") || line.includes("[DONE]"));
    const needle = logFilter === "warn" ? "[WARN]" : "[ERROR]";
    return integrationLogs.filter((line) => line.includes(needle));
  }, [integrationLogs, logFilter]);

  const downloadReport = useCallback(() => {
    if (!diag) return;
    const blob = new Blob([JSON.stringify(diag, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `l-mpv-diagnostics-${diag.app_version}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [diag]);

  const copyReportJson = useCallback(async () => {
    if (!diag) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(diag, null, 2));
      if (!isMountedRef.current) return;
      setIsJsonCopied(true);
      if (jsonCopyTimerRef.current) {
        clearTimeout(jsonCopyTimerRef.current);
      }
      jsonCopyTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setIsJsonCopied(false);
        }
      }, 2500);
    } catch {
      if (!isMountedRef.current) return;
      setIntegrationLogs((prev) => [...prev, `[ERROR] ${f.copyReportError}`]);
    }
  }, [diag, f]);

  const openCacheFolder = useCallback(() => {
    if (!diag?.app_exe_dir) return;
    void invoke("open_path_in_explorer", { path: `${diag.app_exe_dir}/data/cache` })
      .catch(error => setIntegrationLogs(prev => [...prev, `[ERROR] ${f.pathActionError(String(error))}`]));
  }, [diag, f]);

  return (
    <div className="modal__section system-settings">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {integrationLogs[integrationLogs.length - 1] ?? ""}
      </div>
      <AccordionSection isOpen={openIntegration === "diagnostics"}
        onToggle={() => setOpenIntegration(current => current === "diagnostics" ? null : "diagnostics")}
        icon={<Cpu size={16} />} title={dict.settings.systemFields.title}>
      <SystemDiagnosticsSummary embedded info={diag} loading={isLoadingDiag} copied={isCopied}
        onRefresh={() => {
          void fetchDiagnostics(true);
          void checkContextMenuStatus();
        }} onCopy={copyReportToClipboard} actions={<>
        <button type="button" className="system-diagnostics__btn" onClick={downloadReport} disabled={!diag}>
          <Download size={14} aria-hidden="true" />
          <span>{f.btnDownloadReport}</span>
        </button>
        <button
          type="button"
          className={`system-diagnostics__btn${isJsonCopied ? " system-diagnostics__btn--copied" : ""}`}
          onClick={copyReportJson}
          disabled={!diag}
        >
          {isJsonCopied ? <Check size={14} aria-hidden="true" /> : <Braces size={14} aria-hidden="true" />}
          <span>{isJsonCopied ? f.reportCopied : f.btnCopyJson}</span>
        </button>
      </>} />
      </AccordionSection>
      <CacheSettingsSection open={openIntegration === "cache"}
        onToggle={() => setOpenIntegration(current => current === "cache" ? null : "cache")}
        folderAction={<button type="button" className="system-cache-tool" onClick={openCacheFolder} disabled={!diag}>
          <FolderOpen size={13} aria-hidden />{f.btnOpenCacheFolder}
        </button>} />

      <AccordionSection isOpen={openIntegration === "files"}
        onToggle={() => {
          setOpenIntegration((current) => current === "files" ? null : "files");
          void checkContextMenuStatus();
        }}
        icon={<Link2 size={16} />} title={i.fileAssocTitle}>
        <p className="system-settings__description">
          {isLinux
            ? (locale.startsWith("ru")
                ? "Регистрация l-mpv.desktop и назначение L-MPV плеером по умолчанию для видео и аудио через xdg-mime."
                : "Register l-mpv.desktop and set L-MPV as the default video/audio player via xdg-mime.")
            : i.fileAssocSubtitle}
        </p>
        <div className="system-settings__actions">
          <button type="button" disabled={busy} onClick={handleRegisterFileAssoc}
            className="settings-action-btn settings-action-btn--primary">
            {renderBusyIcon(isRegistering, <Link2 size={14} />)}
            {isRegistering ? i.statusLinkingShort : i.btnLinkFiles}
          </button>
          {!isLinux && (
            <button type="button" onClick={handleOpenDefaultApps}
              className="settings-action-btn settings-action-btn--secondary" title={i.btnWindowsParamsTooltip}>
              <ExternalLink size={14} />{i.btnWindowsParams}
            </button>
          )}
          <button type="button" disabled={busy} onClick={handleUnregisterFileAssoc}
            className="settings-action-btn settings-action-btn--danger" title={i.btnUnlinkFilesTooltip}>
            {renderBusyIcon(isUnregistering, <Trash2 size={14} />)}
            {isUnregistering ? i.statusUnlinkingShort : i.btnUnlinkFiles}
          </button>
        </div>
      </AccordionSection>

      {!isLinux && (
        <AccordionSection isOpen={openIntegration === "explorer"}
          onToggle={() => {
            setOpenIntegration((current) => current === "explorer" ? null : "explorer");
            void checkContextMenuStatus();
          }}
          icon={<FileText size={16} />} title={i.cmenuTitle}
          badge={isContextMenuRegistered !== null ? <span className="system-settings__badge" data-active={isContextMenuRegistered}>
            {isContextMenuRegistered ? i.cmenuActive : i.cmenuInactive}
          </span> : undefined}>
          <p className="system-settings__description">{i.cmenuSubtitle}</p>
          <div className="system-settings__actions">
            <button type="button" disabled={busy} onClick={handleRegisterContextMenu}
              className="settings-action-btn settings-action-btn--primary">
              {renderBusyIcon(isContextMenuLoading, <FileText size={14} />)}
              {isContextMenuLoading ? i.statusApplyingShort : i.btnAddCmenuShort}
            </button>
            <button type="button" disabled={busy} onClick={handleUnregisterContextMenu}
              className="settings-action-btn settings-action-btn--danger">
              <Trash2 size={14} />{i.btnRemoveCmenuShort}
            </button>
          </div>
        </AccordionSection>
      )}

      {integrationLogs.length > 0 && <AccordionSection isOpen={logOpen}
        onToggle={() => setLogOpen((current) => !current)} icon={<FileText size={16} />}
        title={i.operationLogTitle}>
        <div className="system-log-filters" role="group" aria-label={i.operationLogTitle}>
          {(["all", "ok", "warn", "error"] as const).map((level) => (
            <button key={level} type="button"
              className="system-log-filter"
              data-active={logFilter === level}
              onClick={() => setLogFilter(level)}>
              {level === "all" ? f.logFilterAll : level === "ok" ? f.logFilterOk : level === "warn" ? f.logFilterWarn : f.logFilterError}
            </button>
          ))}
          <button type="button" className="system-settings__tool" onClick={() => setIntegrationLogs([])}>
            <Trash2 size={13} aria-hidden />{f.btnClearLog}
          </button>
        </div>
        <div className="system-settings__log" role="log" aria-live="off" tabIndex={0}>
          {filteredLogs.map((line, index) => {
            const level = /^\[(OK|DONE)\]/.test(line) ? "success"
              : line.startsWith("[ERROR]") ? "error" : line.startsWith("[WARN]") ? "warning" : "info";
            return <div key={index} data-level={level}>{line}</div>;
          })}
        </div>
      </AccordionSection>}
    </div>
  );
}
