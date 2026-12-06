import type { MediaInfo, PlaybackState } from "../contexts/PlayerStateContext";

/**
 * Duration of a single instantaneous video bitrate bucket in seconds (500 ms).
 */
export const VIDEO_BITRATE_BIN_SEC = 0.5;

/**
 * Playback position jump threshold (in seconds) indicating a seek.
 */
const SEEK_JUMP_THRESHOLD_SEC = 1.5;

/**
 * Jump threshold in half-second buckets (> 1.5s = 3 buckets) indicating a seek.
 */
const SEEK_JUMP_THRESHOLD_BINS = 3;

/**
 * Response payload of the `get_live_video_bitrate` Tauri command.
 */
export interface LiveVideoBitrateResponse {
  /** Bitrate of the current half-second bucket in bps. */
  bitrate_bps: number;
  /** Chronological bitrate history in bps up to the current bucket. */
  history_bps: number[];
  /** Index of the current half-second bucket (`floor(position / 0.5)`). */
  bin_index: number;
  /** Duration of a single bucket in seconds (`0.5`). */
  bin_duration_sec: number;
  /** Whether packet-based calculation is reliably ready. */
  ready: boolean;
}

/**
 * Safely detects whether the media file has an active video stream.
 *
 * @param live Current libmpv playback state.
 * @param media Media file metadata.
 * @returns true if the media file contains a video track.
 */
export function checkHasVideoTrack(
  live: PlaybackState | null,
  media: MediaInfo | null,
): boolean {
  if (live?.has_video) return true;
  if (media?.has_video) return true;
  if (media?.video_codec && media.video_codec.trim() !== "") return true;
  if (media?.width && media.width > 0 && media?.height && media.height > 0) {
    return true;
  }
  return false;
}

/**
 * Extracts the 1-based integer index of the active video track from `mpv` state.
 *
 * @param live Dynamic playback state (`current_vid`).
 * @returns Active video track number (`>= 1`).
 */
export function resolveActiveVideoTrackId(live: PlaybackState | null): number {
  const raw = live?.current_vid?.trim();
  if (!raw) {
    return 1;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

/**
 * Resolves the effective timestamp of the frame on screen in seconds.
 *
 * @param explicitPosition Explicitly passed position from player progress.
 * @param live Dynamic playback state.
 * @param media Media file metadata.
 * @returns Non-negative position in seconds.
 */
export function resolveEffectivePosition(
  explicitPosition: number | undefined,
  live: PlaybackState | null,
  media: MediaInfo | null,
): number {
  if (
    typeof explicitPosition === "number" &&
    Number.isFinite(explicitPosition) &&
    explicitPosition >= 0
  ) {
    return explicitPosition;
  }
  if (
    typeof live?.position === "number" &&
    Number.isFinite(live.position) &&
    live.position >= 0
  ) {
    return live.position;
  }
  if (
    typeof media?.position === "number" &&
    Number.isFinite(media.position) &&
    media.position >= 0
  ) {
    return media.position;
  }
  return 0;
}

/**
 * Converts a timestamp (in seconds) into a half-second bitrate bucket index.
 *
 * @param positionSec Playback position in seconds.
 * @returns Non-negative integer bucket index.
 */
export function positionToBitrateBin(positionSec: number): number {
  if (!Number.isFinite(positionSec) || positionSec <= 0) {
    return 0;
  }
  return Math.max(0, Math.floor(positionSec / VIDEO_BITRATE_BIN_SEC));
}

/**
 * Computes the canonical timestamp (in seconds) for a half-second bucket.
 *
 * @param binIndex Half-second bucket index.
 * @returns Bucket start position in seconds.
 */
export function binToSamplePosition(binIndex: number): number {
  if (!Number.isFinite(binIndex) || binIndex <= 0) {
    return 0;
  }
  return Math.max(0, Math.floor(binIndex)) * VIDEO_BITRATE_BIN_SEC;
}

/**
 * Checks whether a playback position jump occurred in seconds.
 *
 * @param prevPositionSec Previously recorded position in seconds.
 * @param nextPositionSec New position in seconds.
 * @returns true if a seek was detected.
 */
export function isSeekJump(
  prevPositionSec: number | null,
  nextPositionSec: number,
): boolean {
  if (prevPositionSec === null || !Number.isFinite(prevPositionSec)) {
    return false;
  }
  const delta = nextPositionSec - prevPositionSec;
  return delta < -0.35 || delta > SEEK_JUMP_THRESHOLD_SEC;
}

/**
 * Checks whether a half-second bucket index jump occurred (forward or backward seek).
 *
 * @param prevBin Previous bucket index.
 * @param nextBin New bucket index.
 * @returns true if the transition between buckets is a seek.
 */
export function isSeekBinJump(
  prevBin: number | null,
  nextBin: number,
): boolean {
  if (prevBin === null || !Number.isFinite(prevBin) || prevBin < 0) {
    return false;
  }
  const delta = nextBin - prevBin;
  return delta < 0 || delta > SEEK_JUMP_THRESHOLD_BINS;
}

/**
 * Normalizes the bitrate history array for the `BitrateSparkline` component.
 *
 * @param historyBps Raw array of bitrate values in bps.
 * @param limit Maximum number of chart points.
 * @returns Prepared array of positive integers (at least 2 points when data is available).
 */
export function normalizeSparklineHistory(
  historyBps: readonly number[],
  limit: number,
): number[] {
  const maxPoints = Math.max(2, Math.floor(limit || 25));
  const cleaned = historyBps
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0)
    .map((v) => Math.max(1, Math.round(v)));

  if (cleaned.length === 0) {
    return [];
  }
  if (cleaned.length === 1) {
    return [cleaned[0], cleaned[0]];
  }
  return cleaned.length > maxPoints
    ? cleaned.slice(cleaned.length - maxPoints)
    : cleaned;
}

/**
 * Fallback bitrate calculation (for streaming URLs or when packet analyzer is unavailable)
 * without inertial EMA smoothing.
 *
 * @param live Dynamic libmpv state.
 * @param media Media file metadata.
 * @param lastValidBitrate Last confirmed value for the current position.
 * @returns Estimated bitrate in bps.
 */
export function resolveFallbackBitrate(
  live: PlaybackState | null,
  media: MediaInfo | null,
  lastValidBitrate: number,
): number {
  if (!checkHasVideoTrack(live, media)) {
    return 0;
  }

  const liveVideoBitrate = live?.video_bitrate ?? 0;
  if (Number.isFinite(liveVideoBitrate) && liveVideoBitrate > 0) {
    return Math.round(liveVideoBitrate);
  }

  if (Number.isFinite(lastValidBitrate) && lastValidBitrate > 0) {
    return Math.round(lastValidBitrate);
  }

  const mediaVideoBitrate = media?.video_bitrate ?? 0;
  if (Number.isFinite(mediaVideoBitrate) && mediaVideoBitrate > 0) {
    return Math.round(mediaVideoBitrate);
  }

  const totalBitrate = media?.total_bitrate ?? 0;
  const audioBitrate = live?.audio_bitrate ?? media?.audio_bitrate ?? 0;
  if (Number.isFinite(totalBitrate) && totalBitrate > 0) {
    const estimated = Math.max(0, totalBitrate - audioBitrate);
    return Math.round(estimated > 0 ? estimated : totalBitrate);
  }

  return 0;
}
