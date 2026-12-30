import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import type { MediaInfo } from "../../../contexts/PlayerStateContext";
import { BitrateSparkline } from "../BitrateSparkline";
import { useTranslation } from "../../../i18n/LanguageContext";
import { getIntlLocale } from "../../../i18n";

/**
 * Props for the video stream details section.
 */
export interface MediaInfoVideoSectionProps {
  /** Metadata for the currently playing media file. */
  mediaInfo: MediaInfo | null;
  /** Current playback frame. */
  currentFrame: number;
  /** Current video stream bitrate in bps. */
  currentVideoBitrate: number;
  /** Bitrate measurement history for the Sparkline chart. */
  bitrateHistory: number[];
  /** Number of frames dropped by the decoder. */
  droppedFrames: number;
}

/**
 * Modular video stream parameters section (codec, frames, FPS/HDR, bitrate, Sparkline chart).
 * In "Capsule" style, rendered as a standalone floating card.
 */
export const MediaInfoVideoSection: React.FC<MediaInfoVideoSectionProps> = ({
  mediaInfo,
  currentFrame,
  currentVideoBitrate,
  bitrateHistory,
  droppedFrames,
}) => {
  const { dict, locale } = useTranslation();
  const numberLocale = getIntlLocale(locale);

  const displayWidth =
    mediaInfo && (mediaInfo.source_width ?? 0) > 0
      ? mediaInfo.source_width!
      : (mediaInfo?.width ?? 0);
  const displayHeight =
    mediaInfo && (mediaInfo.source_height ?? 0) > 0
      ? mediaInfo.source_height!
      : (mediaInfo?.height ?? 0);

  const hasVideo = Boolean(
    mediaInfo?.has_video ||
      mediaInfo?.video_codec ||
      (displayWidth > 0 && displayHeight > 0)
  );

  const resolutionSuffix =
    displayWidth > 0 && displayHeight > 0 ? `${displayWidth}x${displayHeight}` : "";

  const hasOutputMismatch = Boolean(
    mediaInfo &&
      mediaInfo.width > 0 &&
      mediaInfo.height > 0 &&
      resolutionSuffix &&
      (mediaInfo.width !== displayWidth || mediaInfo.height !== displayHeight)
  );

  const videoResolutionTitle = hasOutputMismatch && mediaInfo
    ? `${resolutionSuffix} → ${mediaInfo.width}x${mediaInfo.height}`
    : undefined;

  const videoText = hasVideo
    ? mediaInfo?.video_codec
      ? `${mediaInfo.video_codec}${resolutionSuffix ? ` (${resolutionSuffix})` : ""}`
      : resolutionSuffix || "—"
    : "—";

  const framesText =
    mediaInfo && mediaInfo.frame_count > 0
      ? `${currentFrame} / ${mediaInfo.frame_count}`
      : currentFrame > 0
      ? `${currentFrame}`
      : "—";

  const fpsHdrText = hasVideo
    ? mediaInfo?.fps && mediaInfo.fps > 0
      ? `${mediaInfo.fps.toFixed(3)} / ${mediaInfo.hdr_info || "SDR"}`
      : mediaInfo?.hdr_info
      ? mediaInfo.hdr_info
      : "—"
    : "—";

  return (
    <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.video}</span>
        <span data-lg-mutation="text" className="media-info__value" title={videoResolutionTitle}>{videoText}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.frames}</span>
        <span data-lg-mutation="text" className="media-info__value">{framesText}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.fpsHdr}</span>
        <span data-lg-mutation="text" className="media-info__value">{fpsHdrText}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.colorSpace}</span>
        <span data-lg-mutation="text" className="media-info__value">{mediaInfo?.color_space || "—"}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.bitDepth}</span>
        <span data-lg-mutation="text" className="media-info__value">{mediaInfo?.bit_depth || "—"}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.currentBitrate}</span>
        <div className="media-info__bitrate-wrap">
          <BitrateSparkline data={bitrateHistory} />
          <span data-lg-mutation="text" className="media-info__value">
            {currentVideoBitrate > 0
              ? `${Math.round(currentVideoBitrate / 1000).toLocaleString(numberLocale)} ${dict.mediaInfoModal.kbps}`
              : "—"}
          </span>
        </div>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.totalBitrate}</span>
        <span data-lg-mutation="text" className="media-info__value">
          {mediaInfo?.total_bitrate && mediaInfo.total_bitrate > 0
            ? `${Math.round(mediaInfo.total_bitrate / 1000).toLocaleString(numberLocale)} ${dict.mediaInfoModal.kbps}`
            : "—"}
        </span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.droppedFrames}</span>
        <span data-lg-mutation="text" className="media-info__value">{droppedFrames}</span>
      </div>
    </div>
  );
};

