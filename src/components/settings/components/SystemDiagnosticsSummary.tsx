import { useCallback, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu } from "lucide-react";
import { showOsd } from "../../../hooks/useOsd";
import { useTranslation } from "../../../i18n/LanguageContext";
import { CopyCheckMorphIcon } from "../../common/CopyCheckMorphIcon";
import { RefreshMorphIcon } from "../../common/RefreshMorphIcon";
import { DiagnosticsSkeleton } from "../../common/ShimmerSkeleton";
import type { SystemDiagnosticsInfo } from "../lib/systemDiagnostics";
import {
  DiagnosticsCoreCard,
  DiagnosticsEnvCard,
  DiagnosticsGraphicsCard,
  type QuickFolderItem,
} from "./diagnostics/DiagnosticsCards";
import {
  computeDiskUsagePercent,
  formatDriveRoot,
  hasActionablePath,
} from "./diagnostics/formatDiagnostics";

interface Props {
  embedded?: boolean;
  info: SystemDiagnosticsInfo | null;
  loading: boolean;
  copied: boolean;
  onRefresh: () => void;
  onCopy: () => void;
  actions?: ReactNode;
}

/**
 * System components summary grouped into 3 semantic cards with quick folder shortcuts.
 */
export function SystemDiagnosticsSummary({
  info,
  loading,
  copied,
  onRefresh,
  onCopy,
  actions,
  embedded = false,
}: Props) {
  const { dict } = useTranslation();
  const f = dict.settings.systemFields;
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const openFolder = useCallback(
    (
      path?: string,
      command: "open_path_in_explorer" | "open_logs_folder" = "open_path_in_explorer",
    ) => {
      const call =
        command === "open_logs_folder"
          ? invoke<void>("open_logs_folder")
          : path
          ? invoke<void>("open_path_in_explorer", { path })
          : null;
      if (!call) return;
      void call.catch((error) => {
        showOsd(f.pathActionError(String(error)), { isError: true });
      });
    },
    [f],
  );

  const diskLow = Boolean(info && info.disk_total_mb > 0 && info.disk_free_mb < 1024);
  const diskUsedPct = info ? computeDiskUsagePercent(info.disk_free_mb, info.disk_total_mb) : 0;
  const driveRoot = info ? formatDriveRoot(info.app_exe_dir) : "";
  const vramGb = info ? (info.gpu_vram_mb / 1024).toFixed(1) : "0.0";

  const quickFolders = useMemo<QuickFolderItem[]>(() => {
    if (!info) return [];
    const cacheDir = info.app_exe_dir ? `${info.app_exe_dir}/data/cache` : "";
    const candidates: QuickFolderItem[] = [
      {
        id: "config",
        label: f.folderConfig,
        path: info.config_dir || `${info.app_exe_dir}/config`,
        warn: false,
        onClick: () => openFolder(info.config_dir || `${info.app_exe_dir}/config`),
      },
      {
        id: "logs",
        label: f.folderLogs,
        path: info.logs_dir || `${info.app_exe_dir}/logs`,
        warn: Boolean(info.logs_fallback_active),
        titleExtra: info.logs_fallback_active ? ` · ${f.logsFallbackHint}` : "",
        onClick: () => openFolder(info.logs_dir, "open_logs_folder"),
      },
      {
        id: "models",
        label: f.folderModels,
        path: info.models_dir || `${info.app_exe_dir}/models/onnx`,
        warn: false,
        onClick: () => openFolder(info.models_dir || `${info.app_exe_dir}/models/onnx`),
      },
      {
        id: "inference",
        label: f.folderInference,
        path: info.inference_dir || `${info.app_exe_dir}/inference`,
        warn: false,
        onClick: () => openFolder(info.inference_dir || `${info.app_exe_dir}/inference`),
      },
      {
        id: "cache",
        label: f.folderCache,
        path: cacheDir,
        warn: false,
        onClick: () => openFolder(cacheDir),
      },
    ];
    return candidates.filter((item) => hasActionablePath(item.path));
  }, [info, f, openFolder]);

  return (
    <section
      className={
        embedded
          ? "system-diagnostics system-diagnostics--embedded"
          : "glass-section settings-group-card system-diagnostics"
      }
      aria-busy={loading}
    >
      {!embedded && (
        <div className="system-diagnostics__header">
          <h3>
            <Cpu size={17} aria-hidden="true" />
            {f.title}
          </h3>
        </div>
      )}

      {loading && !info ? (
        <DiagnosticsSkeleton label={f.loadingDiagnostics} />
      ) : (
        info && (
          <div className="system-diagnostics__groups">
            <DiagnosticsCoreCard info={info} />
            <DiagnosticsGraphicsCard info={info} vramGb={vramGb} />
            <DiagnosticsEnvCard
              info={info}
              driveRoot={driveRoot}
              diskLow={diskLow}
              diskUsedPct={diskUsedPct}
              quickFolders={quickFolders}
            />
          </div>
        )
      )}

      <div className="system-diagnostics__tools">
        <div className="system-diagnostics__tools-group">
          <button
            type="button"
            disabled={!info || loading}
            onClick={onCopy}
            className={`system-diagnostics__btn system-diagnostics__btn--primary${
              copied ? " system-diagnostics__btn--copied" : ""
            }`}
            title={f.btnCopyReportTooltip}
          >
            <CopyCheckMorphIcon copied={copied} size={14} />
            <span>{copied ? f.reportCopied : f.btnCopyReport}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setRefreshTrigger((prev) => prev + 1);
              onRefresh();
            }}
            className="system-diagnostics__btn"
            title={f.btnRefreshTooltip}
          >
            <RefreshMorphIcon spinning={loading} triggerKey={refreshTrigger} size={14} />
            <span>{f.btnRefresh}</span>
          </button>
        </div>
        {actions && (
          <div className="system-diagnostics__tools-group system-diagnostics__tools-group--end">
            {actions}
          </div>
        )}
      </div>
    </section>
  );
}
