export const VOLUME_FEEDBACK_EVENT = "l-mpv-volume-feedback";
export const VOLUME_INDICATOR_STORAGE_KEY = "l-mpv-volume-indicator-enabled";

export interface VolumeFeedbackDetail {
  volume: number;
  previousVolume?: number;
}

export function isVolumeIndicatorEnabled(): boolean {
  try {
    return localStorage.getItem(VOLUME_INDICATOR_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setVolumeIndicatorEnabled(enabled: boolean): void {
  localStorage.setItem(VOLUME_INDICATOR_STORAGE_KEY, String(enabled));
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}

/** Explicit user feedback; restoring settings and playback polling stay silent. */
export function triggerVolumeFeedback(volume: number, previousVolume?: number): void {
  if (!isVolumeIndicatorEnabled() || !Number.isFinite(volume)) return;
  const clamped = Math.max(0, Math.min(150, volume));
  const detail: VolumeFeedbackDetail = {
    volume: clamped,
    previousVolume:
      typeof previousVolume === "number" && Number.isFinite(previousVolume)
        ? Math.max(0, Math.min(150, previousVolume))
        : undefined,
  };
  window.dispatchEvent(new CustomEvent<VolumeFeedbackDetail>(VOLUME_FEEDBACK_EVENT, { detail }));
}

export function isVolumeOsdEnabled(): boolean {
  try {
    return localStorage.getItem("l-mpv-volume-osd") === "true";
  } catch {
    return false;
  }
}

export function setVolumeOsdEnabled(enabled: boolean): void {
  localStorage.setItem("l-mpv-volume-osd", String(enabled));
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
}
