import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import type { MediaInfo } from "../../../contexts/PlayerStateContext";
import { useTranslation } from "../../../i18n/LanguageContext";
import { getIntlLocale } from "../../../i18n";

/**
 * Props for the audio stream details section.
 */
export interface MediaInfoAudioSectionProps {
  /** Metadata for the currently playing media file. */
  mediaInfo: MediaInfo | null;
  /** Current audio stream bitrate in bps. */
  audioBitrate: number;
  /** Current volume level (percentage). */
  currentVolume: number;
}

/**
 * Modular audio stream parameters section (codec, channels, bitrate, volume).
 * In "Capsule" style, rendered as a standalone floating card.
 */
export const MediaInfoAudioSection: React.FC<MediaInfoAudioSectionProps> = ({
  mediaInfo,
  audioBitrate,
  currentVolume,
}) => {
  const { dict, locale } = useTranslation();
  const numberLocale = getIntlLocale(locale);

  const channelsCount = Number(mediaInfo?.audio_channels);
  const validChannels =
    Number.isFinite(channelsCount) && channelsCount > 0
      ? String(channelsCount)
      : "";
  const audioCodec = mediaInfo?.audio_codec?.trim() || "";
  const audioText = audioCodec
    ? `${audioCodec}${validChannels ? ` (${validChannels} ${dict.mediaInfoModal.ch})` : ""}`
    : validChannels
    ? `${validChannels} ${dict.mediaInfoModal.ch}`
    : "—";

  return (
    <div {...glassSurface("media-info-section", { motion: "none" })} className="media-info__section">
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.audio}</span>
        <span data-lg-mutation="text" className="media-info__value">{audioText}</span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.bitrate}</span>
        <span data-lg-mutation="text" className="media-info__value">
          {audioBitrate > 0
            ? `${Math.round(audioBitrate / 1000).toLocaleString(numberLocale)} ${dict.mediaInfoModal.kbps}`
            : "—"}
        </span>
      </div>
      <div className="media-info__row">
        <span className="media-info__label">{dict.mediaInfoModal.volume}</span>
        <span data-lg-mutation="text" className="media-info__value">{Math.round(currentVolume)}%</span>
      </div>
    </div>
  );
};

