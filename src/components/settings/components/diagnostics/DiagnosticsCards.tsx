import {
  AlertTriangle,
  AppWindow,
  CheckCircle2,
  Clapperboard,
  Cpu,
  FileSearch,
  Film,
  FolderOpen,
  Globe,
  HardDrive,
  Layers,
  Monitor,
  MousePointerClick,
  Package,
  Scaling,
  Type,
  Zap,
} from "lucide-react";
import { useTranslation } from "../../../../i18n/LanguageContext";
import type { SystemDiagnosticsInfo } from "../../lib/systemDiagnostics";
import { DiagnosticGroupCard } from "./DiagnosticGroupCard";
import { DiagnosticRow } from "./DiagnosticRow";
import {
  buildAiRuntimeChips,
  formatFfmpegVersion,
  formatLibmpvVersion,
  formatMediainfoVersion,
  hasActionablePath,
  hasKnownWebViewVersion,
} from "./formatDiagnostics";

export interface QuickFolderItem {
  id: string;
  label: string;
  path: string;
  warn: boolean;
  titleExtra?: string;
  onClick: () => void;
}

/**
 * Core player executable and native media library diagnostics card.
 */
export function DiagnosticsCoreCard({ info }: { info: SystemDiagnosticsInfo }) {
  const { dict } = useTranslation();
  const f = dict.settings.systemFields;
  const ffmpegText = formatFfmpegVersion(info, f);
  const libmpvText = formatLibmpvVersion(info, f);

  return (
    <DiagnosticGroupCard icon={<Package size={16} strokeWidth={2.3} />} title={f.groupCoreTitle}>
      <DiagnosticRow
        icon={<AppWindow size={14} />}
        label={f.coreTitle}
        status={info.exe_dir_writable ? "ok" : "warn"}
        path={info.app_exe_dir}
        allowOpenFolder
      >
        <span>
          v{info.app_version} · {info.app_arch}
          {info.exe_dir_writable ? ` · ${f.exeWritableOkShort}` : ""}
        </span>
        {!info.exe_dir_writable && (
          <span className="system-settings__badge system-settings__badge--warn">
            {f.exeWritableNo}
          </span>
        )}
      </DiagnosticRow>

      <DiagnosticRow
        icon={<Clapperboard size={14} />}
        label={f.libmpvTitle}
        status={!info.libmpv_available ? "bad" : info.player_update_required ? "warn" : "ok"}
        path={info.libmpv_path}
        allowOpenFolder
      >
        <span>{info.libmpv_available ? libmpvText : f.libmpvMissing}</span>
        {info.libmpv_has_animejanai && (
          <span
            className="system-settings__badge system-settings__badge--accent"
            title={f.animejanaiCompiled}
          >
            <CheckCircle2 size={11} aria-hidden="true" />
            vf_animejanai
          </span>
        )}
        {info.player_update_required && (
          <span className="system-settings__badge system-settings__badge--warn">
            <AlertTriangle size={11} aria-hidden="true" />
            {f.playerUpdateRequired}
          </span>
        )}
      </DiagnosticRow>

      <DiagnosticRow
        icon={<Film size={14} />}
        label={f.ffmpegTitle}
        status={info.ffmpeg_available ? "ok" : "bad"}
        path={info.ffmpeg_path}
        allowOpenFolder
      >
        <span title={info.ffmpeg_version}>
          {info.ffmpeg_available ? ffmpegText : f.statusMissing}
        </span>
      </DiagnosticRow>

      <DiagnosticRow
        icon={<FileSearch size={14} />}
        label={f.mediainfoTitle}
        status={info.mediainfo_available ? "ok" : "bad"}
        path={info.mediainfo_path}
        allowOpenFolder
      >
        <span>
          {info.mediainfo_available ? formatMediainfoVersion(info) : f.statusMissing}
        </span>
      </DiagnosticRow>
    </DiagnosticGroupCard>
  );
}

/**
 * GPU hardware and AI upscaling runtime diagnostics card.
 */
export function DiagnosticsGraphicsCard({
  info,
  vramGb,
}: {
  info: SystemDiagnosticsInfo;
  vramGb: string;
}) {
  const { dict } = useTranslation();
  const f = dict.settings.systemFields;
  const aiChips = buildAiRuntimeChips(info, f);
  const hasAnyAiWarn = aiChips.some((chip) => chip.state === "warn");

  return (
    <DiagnosticGroupCard icon={<Zap size={16} strokeWidth={2.3} />} title={f.groupGraphicsTitle}>
      <DiagnosticRow
        icon={<Cpu size={14} />}
        label={f.hardwareTitle}
        status={info.gpu_name ? "ok" : "warn"}
      >
        <span>
          {info.gpu_name} · {vramGb} GB
          {info.gpu_supports_tensorrt && info.gpu_sm_arch ? ` · ${info.gpu_sm_arch}` : ""}
        </span>
        <span
          className="system-settings__badge system-settings__badge--accent"
          title={`${f.gpuRecommended}: ${info.gpu_recommended_backend}`}
        >
          {info.gpu_recommended_backend}
        </span>
      </DiagnosticRow>

      <DiagnosticRow
        icon={<Scaling size={14} />}
        label={f.aiInferenceTitle}
        status={hasAnyAiWarn ? "warn" : "ok"}
        path={info.models_dir}
        allowOpenFolder={hasActionablePath(info.models_dir)}
      >
        <div className="system-ai-chips">
          {aiChips.map((chip) => (
            <span
              key={chip.id}
              className={`system-ai-chip system-ai-chip--${chip.state}`}
              title={chip.tooltip}
            >
              <i className="system-ai-chip__dot" aria-hidden="true" />
              <span>
                {chip.label}
                {chip.state === "warn" ? ` · ${chip.badgeText}` : ""}
              </span>
            </span>
          ))}
          <span className="system-diagnostics__muted">
            {f.modelsSummary(info.models_count, info.compiled_engines_count)}
          </span>
        </div>
      </DiagnosticRow>
    </DiagnosticGroupCard>
  );
}

/**
 * OS environment, storage, shell integration, and quick folder shortcuts card.
 */
export function DiagnosticsEnvCard({
  info,
  driveRoot,
  diskLow,
  diskUsedPct,
  quickFolders,
}: {
  info: SystemDiagnosticsInfo;
  driveRoot: string;
  diskLow: boolean;
  diskUsedPct: number;
  quickFolders: QuickFolderItem[];
}) {
  const { dict } = useTranslation();
  const f = dict.settings.systemFields;
  const i = dict.settings.integrationFields;

  return (
    <DiagnosticGroupCard icon={<Layers size={16} strokeWidth={2.3} />} title={f.groupEnvTitle}>
      <DiagnosticRow
        icon={<Monitor size={14} />}
        label={f.osTitle}
        status={info.os_name ? "ok" : "warn"}
      >
        <span>
          {info.os_name || "—"}
          {info.os_build ? ` · ${f.osBuildShort(info.os_build)}` : ""}
        </span>
      </DiagnosticRow>

      <DiagnosticRow
        icon={<Globe size={14} />}
        label={f.webview2Title}
        status={hasKnownWebViewVersion(info.webview2_version) ? "ok" : "warn"}
      >
        <span>
          {hasKnownWebViewVersion(info.webview2_version) ? info.webview2_version : "—"}
        </span>
      </DiagnosticRow>

      <DiagnosticRow
        icon={<HardDrive size={14} />}
        label={f.diskTitle}
        status={info.disk_total_mb <= 0 || diskLow ? "warn" : "ok"}
      >
        <div className="system-diagnostics__disk-detail">
          <span>
            {driveRoot ? `${driveRoot} · ` : ""}
            {info.disk_total_mb > 0 ? f.diskFree(info.disk_free_mb, info.disk_total_mb) : "—"}
          </span>
          {info.disk_total_mb > 0 && (
            <div className="system-diagnostics__meter" aria-hidden="true">
              <span
                className="system-diagnostics__meter-fill"
                data-warn={diskLow || diskUsedPct >= 90}
                style={{ width: `${diskUsedPct}%` }}
              />
            </div>
          )}
        </div>
      </DiagnosticRow>

      <DiagnosticRow icon={<Type size={14} />} label={f.fontsTitle} status="ok">
        <span>{f.fontsValue(info.fonts_builtin, info.fonts_custom)}</span>
      </DiagnosticRow>

      <DiagnosticRow
        icon={<MousePointerClick size={14} />}
        label={f.contextMenuTitle}
        status="ok"
      >
        <span
          className={`system-inline-status${
            info.context_menu_registered ? " system-inline-status--ok" : ""
          }`}
        >
          <i className="system-inline-status__dot" aria-hidden="true" />
          {info.context_menu_registered ? i.cmenuActive : i.cmenuInactive}
        </span>
      </DiagnosticRow>

      {quickFolders.length > 0 && (
        <DiagnosticRow
          icon={<FolderOpen size={14} />}
          label={f.quickFoldersTitle}
          status={info.logs_fallback_active ? "warn" : "ok"}
        >
          <div className="system-quick-folders">
            {quickFolders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`system-quick-folder${
                  folder.warn ? " system-quick-folder--warn" : ""
                }`}
                title={`${folder.path}${folder.titleExtra ?? ""}`}
                onClick={folder.onClick}
              >
                <FolderOpen size={13} aria-hidden="true" />
                <span>{folder.label}</span>
              </button>
            ))}
          </div>
        </DiagnosticRow>
      )}
    </DiagnosticGroupCard>
  );
}
