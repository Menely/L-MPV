import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import { memo } from "react";
import { VolumeMorphIcon } from "../controls/VolumeMorphIcon";
import { RollingDigits } from "../../common/RollingDigits";
import { ElasticVolumeBar } from "./ElasticVolumeBar";
import { OSD_RIBBON_GEOMETRY } from "./elasticRibbon";

interface VolumeOsdCardProps {
  volume: number;
  initialVolume?: number | null;
  pulseKey?: number;
  label: string;
  closing: boolean;
}

/** Compact volume display mode in corner Glass HUD style with elastic ribbon bar. */
export const VolumeOsdCard = memo(function VolumeOsdCard({
  volume,
  initialVolume = null,
  pulseKey = 0,
  label,
  closing,
}: VolumeOsdCardProps) {
  const isMuted = volume <= 0;
  const isBoosted = volume > 100;
  const roundedVolume = Math.round(volume);

  return (
    <div
      {...glassSurface("hud")} data-lg-leaving={closing || undefined} className={`volume-feedback-osd${closing ? " volume-feedback-osd--closing" : ""}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="volume-feedback-osd__icon-slot">
        <VolumeMorphIcon
          volume={volume}
          size={22}
          {...glassSurface("hud")} data-lg-leaving={closing || undefined} className={`volume-feedback-osd__icon ${
            isMuted
              ? "volume-feedback-osd__icon--muted"
              : "volume-feedback-osd__icon--accent"
          }`}
        />
      </div>
      <div className="volume-feedback-osd__content">
        <div className="volume-feedback-osd__text">
          <span className="volume-feedback-osd__label">{label}</span>
          <span
            {...glassSurface("hud")} data-lg-leaving={closing || undefined} className={`volume-feedback-osd__value${
              isBoosted ? " volume-feedback-osd__value--boost" : ""
            }`}
          >
            <RollingDigits text={`${roundedVolume}%`} value={roundedVolume} />
          </span>
        </div>
        <div className="volume-feedback-osd__bar-track" aria-hidden="true">
          <ElasticVolumeBar
            volume={volume}
            initialVolume={initialVolume}
            pulseKey={pulseKey}
            geometry={OSD_RIBBON_GEOMETRY}
            trackColor="rgba(255, 255, 255, 0.16)"
            fillColor="var(--accent)"
            showNominalTick
            className="volume-feedback-osd__ribbon"
          />
        </div>
      </div>
    </div>
  );
});
