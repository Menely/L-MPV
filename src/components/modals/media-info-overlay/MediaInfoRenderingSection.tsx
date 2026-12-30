import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import type { RenderingAndSystemStats } from "./mediaInfoOverlayUtils";
import { formatBytes } from "./mediaInfoOverlayUtils";
import { useTranslation } from "../../../i18n/LanguageContext";

/**
 * Props for the hardware and rendering telemetry section.
 */
export interface MediaInfoRenderingSectionProps {
  /** Up-to-date hardware, decoder, and sync measurements. */
  stats: RenderingAndSystemStats | null;
}

/**
 * Modular rendering, system load, and frame sync details section (Tab 2).
 * In "Capsule" style, splits into standalone floating cards:
 * 1. Hardware (CPU, RAM, GPU, VRAM)
 * 2. Decoder & color space (HW decoder, pixel format, gamma, MaxCLL/FALL)
 * 3. Display & sync (Display FPS, A/V Sync, delays)
 */
export const MediaInfoRenderingSection: React.FC<MediaInfoRenderingSectionProps> = ({
  stats,
}) => {
  const { dict } = useTranslation();

  const cpuText = stats
    ? `L-MPV: ${stats.cpu_app_percent.toFixed(1)}% | ${dict.mediaInfoModal.pcLabel}: ${stats.cpu_total_percent.toFixed(1)}%`
    : "—";

  const ramText = stats
    ? `L-MPV: ${formatBytes(stats.ram_app_bytes)} | ${dict.mediaInfoModal.pcLabel}: ${formatBytes(
        stats.ram_total_used_bytes
      )} / ${formatBytes(stats.ram_total_bytes)}`
    : "—";

  const gpuName = stats?.gpu_name || undefined;
  const gpuLoadText =
    stats && stats.gpu_load_available
      ? `L-MPV: ${stats.gpu_app_percent.toFixed(1)}% | ${dict.mediaInfoModal.pcLabel}: ${stats.gpu_total_percent.toFixed(1)}%`
      : "—";
  const vramText =
    stats && stats.vram_total_bytes > 0
      ? stats.vram_used_bytes > 0
        ? `L-MPV: ${formatBytes(stats.vram_used_bytes)} / ${formatBytes(
            stats.vram_total_bytes
          )}`
        : formatBytes(stats.vram_total_bytes)
      : "—";

  const hwdecLabel = stats?.hwdec_current
    ? stats.hwdec_active
      ? `${stats.hwdec_current.toUpperCase()} (HW)`
      : stats.hwdec_current.toLowerCase() === "no" || !stats.hwdec_current
      ? "Software (CPU)"
      : `${stats.hwdec_current.toUpperCase()} (SW)`
    : "—";

  const cllFallText =
    stats && (stats.max_cll > 0 || stats.max_fall > 0)
      ? `${Math.round(stats.max_cll)} nit / ${Math.round(stats.max_fall)} nit`
      : "—";

  const avSyncText = stats
    ? `${stats.av_sync_ms >= 0 ? "+" : ""}${stats.av_sync_ms.toFixed(1)} ms`
    : "—";

  const displayFpsText =
    stats && stats.display_fps > 0
      ? `${stats.display_fps.toFixed(3)} Hz`
      : "—";

  const delayedText = stats
    ? `${stats.vo_delayed_frames} ${dict.mediaInfoModal.delayedWord} / ${stats.vo_mistimed_frames} ${dict.mediaInfoModal.mistimedWord}`
    : "—";

  return (
    <>
      {/* ─── Card 1: Hardware Monitor ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.hardwareTitle}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">{dict.mediaInfoModal.cpu}</span>
          <span data-lg-mutation="text" className="media-info__value">{cpuText}</span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">{dict.mediaInfoModal.ram}</span>
          <span data-lg-mutation="text" className="media-info__value">{ramText}</span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">{dict.mediaInfoModal.gpu}</span>
          <span data-lg-mutation="text" className="media-info__value" title={gpuName}>
            {gpuLoadText}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">{dict.mediaInfoModal.vram}</span>
          <span data-lg-mutation="text" className="media-info__value">{vramText}</span>
        </div>
      </div>

      {/* ─── Card 2: Decoder & Color ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.decoderTitle}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">{dict.mediaInfoModal.hwdec}</span>
          <span
            data-lg-mutation="text" className={`media-info__value ${
              stats?.hwdec_active ? "media-info__value--accent" : ""
            }`}
          >
            {hwdecLabel}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.pixelFormat}
          </span>
          <span data-lg-mutation="text" className="media-info__value">
            {stats?.pixel_format || "—"}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.colorRange}
          </span>
          <span data-lg-mutation="text" className="media-info__value">
            {stats?.color_range || "—"}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.colorTransfer}
          </span>
          <span data-lg-mutation="text" className="media-info__value">
            {stats?.color_transfer || stats?.color_space || "—"}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.maxCllFall}
          </span>
          <span data-lg-mutation="text" className="media-info__value">{cllFallText}</span>
        </div>
      </div>

      {/* ─── Card 3: Sync & Display ─── */}
      <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
        <div className="media-info__section-header">
          <span className="media-info__section-title">
            {dict.mediaInfoModal.displaySyncTitle}
          </span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.displayFps}
          </span>
          <span data-lg-mutation="text" className="media-info__value">{displayFpsText}</span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.avSync}
          </span>
          <span data-lg-mutation="text" className="media-info__value">{avSyncText}</span>
        </div>
        <div className="media-info__row">
          <span className="media-info__label">
            {dict.mediaInfoModal.voDelayed}
          </span>
          <span data-lg-mutation="text" className="media-info__value">{delayedText}</span>
        </div>
      </div>
    </>
  );
};

