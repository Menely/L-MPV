import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { PlaybackState, MediaInfo } from "../contexts/PlayerStateContext";
import {
  binToSamplePosition,
  checkHasVideoTrack,
  isSeekBinJump,
  LiveVideoBitrateResponse,
  normalizeSparklineHistory,
  positionToBitrateBin,
  resolveActiveVideoTrackId,
  resolveEffectivePosition,
  resolveFallbackBitrate,
} from "../utils/videoBitrateLogic";

/**
 * Input parameters for the useVideoBitrate custom hook.
 */
export interface UseVideoBitrateParams {
  /** Current dynamic playback state from libmpv. */
  liveState: PlaybackState | null;
  /** Metadata and static properties of the opened media file. */
  mediaInfo: MediaInfo | null;
  /** Current playback position in seconds (time-pos). */
  position?: number;
  /**
   * Sampling interval in milliseconds (retained for API backward compatibility).
   */
  intervalMs?: number;
  /** Maximum queue length of bitrate history points for Sparkline (defaults to 25). */
  historyLimit?: number;
}

/**
 * Return value interface for the useVideoBitrate hook.
 */
export interface UseVideoBitrateReturn {
  /** Current exact video bitrate in bps (0 if no video track). */
  bitrate: number;
  /** Vector history of bitrate points in bps for the Sparkline chart. */
  history: number[];
}

/**
 * Monitors instantaneous video stream bitrate synchronized to the current frame (`position`).
 *
 * Architecture:
 * 1. Queries the Rust backend for exact half-second bitrate buckets by presentation
 *    timestamps (`PTS`) of real container video packets instead of `mpv`'s lagging GOP `video-bitrate`.
 * 2. Avoids inertial EMA smoothing: transitions from high-motion to static scenes
 *    update the value and `Sparkline` chart immediately at the frame boundary.
 * 3. Builds a retrospective `Sparkline` (last 12.5s) immediately when opening the `I` overlay
 *    at any second, while paused, or right after seeking.
 *
 * @param params State, playback position, and history size parameters.
 * @returns Current bitrate and time-synchronized measurement history.
 */
export function useVideoBitrate({
  liveState,
  mediaInfo,
  position,
  historyLimit = 25,
}: UseVideoBitrateParams): UseVideoBitrateReturn {
  const [bitrate, setBitrate] = useState<number>(0);
  const [history, setHistory] = useState<number[]>([]);

  const isMountedRef = useRef<boolean>(true);
  const liveStateRef = useRef<PlaybackState | null>(liveState);
  liveStateRef.current = liveState;

  const mediaInfoRef = useRef<MediaInfo | null>(mediaInfo);
  mediaInfoRef.current = mediaInfo;

  const requestEpochRef = useRef<number>(0);
  const nextRequestIdRef = useRef<number>(0);
  const latestAppliedReqIdRef = useRef<number>(0);
  const lastResolvedBinRef = useRef<number>(-1);
  const inFlightBinRef = useRef<number>(-1);
  const lastSeenBinRef = useRef<number | null>(null);
  const lastValidBitrateRef = useRef<number>(0);

  const activePath = liveState?.path || mediaInfo?.path || "";
  const activeVideoTrack = resolveActiveVideoTrackId(liveState);
  const activeDuration = liveState?.duration || mediaInfo?.duration || 0;
  const hasVideo = checkHasVideoTrack(liveState, mediaInfo);
  const effectivePos = resolveEffectivePosition(position, liveState, mediaInfo);
  const currentBin = positionToBitrateBin(effectivePos);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestEpochRef.current += 1;
    };
  }, []);

  // Reset accumulated metrics when media file or video track changes
  useEffect(() => {
    requestEpochRef.current += 1;
    nextRequestIdRef.current = 0;
    latestAppliedReqIdRef.current = 0;
    lastResolvedBinRef.current = -1;
    inFlightBinRef.current = -1;
    lastSeenBinRef.current = null;
    lastValidBitrateRef.current = 0;
    setBitrate(0);
    setHistory([]);
  }, [activePath, activeVideoTrack]);

  // Synchronize bitrate and history strictly by half-second frame bucket index
  useEffect(() => {
    if (!activePath || !hasVideo) {
      lastResolvedBinRef.current = -1;
      inFlightBinRef.current = -1;
      setBitrate(0);
      setHistory([]);
      return;
    }

    const seekDetected = isSeekBinJump(lastSeenBinRef.current, currentBin);
    lastSeenBinRef.current = currentBin;

    if (seekDetected) {
      lastResolvedBinRef.current = -1;
      inFlightBinRef.current = -1;
      lastValidBitrateRef.current = 0;
    }

    if (
      lastResolvedBinRef.current === currentBin ||
      inFlightBinRef.current === currentBin
    ) {
      return;
    }

    const epoch = requestEpochRef.current;
    const reqId = nextRequestIdRef.current + 1;
    nextRequestIdRef.current = reqId;
    inFlightBinRef.current = currentBin;
    const samplePosition = binToSamplePosition(currentBin);

    invoke<LiveVideoBitrateResponse>("get_live_video_bitrate", {
      path: activePath,
      videoTrack: activeVideoTrack,
      position: samplePosition,
      durationHint: activeDuration > 0 ? activeDuration : null,
      historyLen: historyLimit,
    })
      .then((resp) => {
        if (
          !isMountedRef.current ||
          epoch !== requestEpochRef.current ||
          reqId < latestAppliedReqIdRef.current
        ) {
          return;
        }
        if (inFlightBinRef.current === currentBin) {
          inFlightBinRef.current = -1;
        }
        if (resp && resp.ready && resp.bitrate_bps > 0) {
          latestAppliedReqIdRef.current = reqId;
          lastResolvedBinRef.current = currentBin;
          const exactBitrate = Math.round(resp.bitrate_bps);
          lastValidBitrateRef.current = exactBitrate;
          setBitrate(exactBitrate);
          setHistory(normalizeSparklineHistory(resp.history_bps, historyLimit));
        }
      })
      .catch(() => {
        if (
          !isMountedRef.current ||
          epoch !== requestEpochRef.current ||
          reqId < latestAppliedReqIdRef.current
        ) {
          return;
        }
        if (inFlightBinRef.current === currentBin) {
          inFlightBinRef.current = -1;
        }
        const fallback = resolveFallbackBitrate(
          liveStateRef.current,
          mediaInfoRef.current,
          lastValidBitrateRef.current,
        );
        if (fallback <= 0) {
          setBitrate(0);
          return;
        }
        latestAppliedReqIdRef.current = reqId;
        lastResolvedBinRef.current = currentBin;
        lastValidBitrateRef.current = fallback;
        setBitrate(fallback);
        setHistory((prev) => {
          if (seekDetected || prev.length === 0) {
            return [fallback, fallback];
          }
          return normalizeSparklineHistory([...prev, fallback], historyLimit);
        });
      });
  }, [
    activePath,
    activeVideoTrack,
    activeDuration,
    hasVideo,
    currentBin,
    historyLimit,
  ]);

  return {
    bitrate,
    history,
  };
}
