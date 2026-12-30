import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../i18n/LanguageContext";
import {
  VOLUME_FEEDBACK_EVENT,
  isVolumeIndicatorEnabled,
  isVolumeOsdEnabled,
  type VolumeFeedbackDetail,
} from "../../utils/volumeFeedback";
import { useFeedbackLifetime } from "../../hooks/useFeedbackLifetime";
import { VolumeOsdCard } from "./volume-indicator/VolumeOsdCard";
import { VolumeRulerOverlay } from "./volume-indicator/VolumeRulerOverlay";

interface VolumeFeedbackState {
  volume: number;
  initialVolume: number | null;
  pulseKey: number;
  closing: boolean;
}

function parseFeedbackDetail(raw: unknown): { volume: number; previousVolume?: number } | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { volume: Math.max(0, Math.min(150, raw)) };
  }
  if (raw && typeof raw === "object") {
    const candidate = raw as Partial<VolumeFeedbackDetail>;
    if (typeof candidate.volume === "number" && Number.isFinite(candidate.volume)) {
      return {
        volume: Math.max(0, Math.min(150, candidate.volume)),
        previousVolume:
          typeof candidate.previousVolume === "number" && Number.isFinite(candidate.previousVolume)
            ? Math.max(0, Math.min(150, candidate.previousVolume))
            : undefined,
      };
    }
  }
  return null;
}

export function VolumeIndicator() {
  const { dict } = useTranslation();
  const [feedback, setFeedback] = useState<VolumeFeedbackState | null>(null);
  const [osd, setOsd] = useState(isVolumeOsdEnabled);
  const lastVolumeRef = useRef<number | null>(null);

  const { restart, cancel } = useFeedbackLifetime({
    holdMs: 950,
    feature: "volumeRibbon",
    onFade: () => setFeedback((previous) => (previous ? { ...previous, closing: true } : null)),
    onRemove: () => setFeedback(null),
  });

  useEffect(() => {
    const onVolume = (event: Event) => {
      if (!isVolumeIndicatorEnabled()) return;
      const parsed = parseFeedbackDetail((event as CustomEvent<unknown>).detail);
      if (!parsed) return;
      const prevVol = parsed.previousVolume ?? lastVolumeRef.current;
      const isEdgeBump =
        (parsed.volume <= 0 || parsed.volume >= 150) &&
        prevVol !== null &&
        Math.abs(parsed.volume - prevVol) < 0.01;
      lastVolumeRef.current = parsed.volume;
      restart();
      setFeedback((current) => ({
        volume: parsed.volume,
        // Seed the spring only on fresh mount so mid-flight updates stay continuous.
        initialVolume: current ? current.initialVolume : prevVol ?? parsed.volume,
        pulseKey: (current?.pulseKey ?? 0) + (isEdgeBump ? 1 : 0),
        closing: false,
      }));
    };

    const onSettingsChanged = () => {
      const nextOsd = isVolumeOsdEnabled();
      setOsd((prevOsd) => {
        if (prevOsd !== nextOsd) {
          // Reset initial seed when switching overlay style so the newly mounted
          // view starts cleanly at the current level instead of replaying an old jump.
          setFeedback((current) =>
            current ? { ...current, initialVolume: current.volume } : null,
          );
        }
        return nextOsd;
      });
      if (!isVolumeIndicatorEnabled()) {
        cancel();
        setFeedback(null);
      }
    };

    window.addEventListener(VOLUME_FEEDBACK_EVENT, onVolume);
    window.addEventListener("l-mpv-settings-changed", onSettingsChanged);
    window.addEventListener("storage", onSettingsChanged);
    return () => {
      window.removeEventListener(VOLUME_FEEDBACK_EVENT, onVolume);
      window.removeEventListener("l-mpv-settings-changed", onSettingsChanged);
      window.removeEventListener("storage", onSettingsChanged);
      cancel();
    };
  }, [cancel, restart]);

  if (!feedback) return null;

  const View = osd ? VolumeOsdCard : VolumeRulerOverlay;
  return (
    <View
      volume={feedback.volume}
      initialVolume={feedback.initialVolume}
      pulseKey={feedback.pulseKey}
      label={dict.controls.volume}
      closing={feedback.closing}
    />
  );
}
