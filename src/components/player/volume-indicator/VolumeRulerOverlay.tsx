import { memo } from "react";
import { VolumeMorphIcon } from "../controls/VolumeMorphIcon";
import { RollingDigits } from "../../common/RollingDigits";
import { ElasticVolumeBar } from "./ElasticVolumeBar";
import {
  ELASTIC_VOLUME_RANGE,
  OVERLAY_RIBBON_GEOMETRY,
  getBoostAccentColor,
} from "./elasticRibbon";

interface VolumeRulerOverlayProps {
  volume: number;
  initialVolume?: number | null;
  pulseKey?: number;
  label: string;
  closing: boolean;
}

/**
 * Minimalist on-screen elastic volume indicator over the video frame:
 * animated speaker icon on the left, spring-bulging ribbon track in the center,
 * and rolling percentage readout on the right.
 */
export const VolumeRulerOverlay = memo(function VolumeRulerOverlay({
  volume,
  initialVolume = null,
  pulseKey = 0,
  label,
  closing,
}: VolumeRulerOverlayProps) {
  const isMuted = volume <= 0;
  const isBoost = volume > ELASTIC_VOLUME_RANGE.nominal;
  const roundedVolume = Math.round(volume);
  const boostStyle = isBoost ? { color: getBoostAccentColor(volume) } : undefined;

  return (
    <div
      className={`volume-feedback${closing ? " volume-feedback--closing" : ""}${
        isBoost ? " volume-feedback--boost" : ""
      }${isMuted ? " volume-feedback--muted" : ""}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label={`${label}: ${roundedVolume}%`}
    >
      <div className="volume-feedback__bar-row">
        <span className="volume-feedback__icon" style={boostStyle} aria-hidden="true">
          <VolumeMorphIcon volume={volume} size={22} />
        </span>

        <div className="volume-feedback__track">
          <ElasticVolumeBar
            volume={volume}
            initialVolume={initialVolume}
            pulseKey={pulseKey}
            geometry={OVERLAY_RIBBON_GEOMETRY}
            backingColor="rgba(12, 14, 18, 0.42)"
            trackColor="rgba(255, 255, 255, 0.24)"
            fillColor="var(--accent)"
            withShadow
            showNominalTick
            className="volume-feedback__ribbon"
          />
        </div>

        <span className="volume-feedback__value" style={boostStyle}>
          <RollingDigits text={`${roundedVolume}%`} value={roundedVolume} />
        </span>
      </div>
    </div>
  );
});
