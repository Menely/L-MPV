import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { usePlayerState } from "../../../contexts/PlayerStateContext";
import { useTranslation } from "../../../i18n/LanguageContext";
import type { SubtitleLine } from "../subtitleTypes";

/**
 * Global cache of parsed subtitles for instant display
 * when reopening the modal. Key: `${mediaPath}:${trackId}`.
 */
const globalSubtitlesCache = new Map<string, SubtitleLine[]>();
let lastMediaFilePath: string | null = null;

/**
 * Track analysis hook: caching, auto-analysis of active track on open,
 * reset on media file change, switching, and re-analysis.
 *
 * Keeps a single track-loading effect (on `mediaInfo.path` change,
 * also triggers on mount) — no duplicate `loadTracks()` on mount.
 */
export function useSubtitlesAnalysis() {
  const { dict } = useTranslation();
  const { tracks, selectSubTrack, disableSubtitles, mediaInfo, loadTracks } = usePlayerState();

  const [lines, setLines] = useState<SubtitleLine[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  /** Analysis error text (e.g. image-based PGS subtitles) for UI display. */
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<number | null>(null);
  const [analyzedTrackTitle, setAnalyzedTrackTitle] = useState<string>("");
  /** Subtitle timing offset in seconds (mpv sub-delay property). */
  const [subDelay, setSubDelayState] = useState(0);

  // Monotonic analysis request counter: discard stale FFmpeg responses
  // if the user rapidly switches tracks (async invoke race).
  const analyzeSeqRef = useRef(0);
  // Key of active target track `${mediaPath}:${trackId}` to guard against cache races.
  const activeTargetKeyRef = useRef<string | null>(null);
  // Key of last track dispatched for analysis `${mediaPath}:${trackId}`
  // to prevent redundant repeated calls on re-renders.
  const lastAnalyzedTargetRef = useRef<string | null>(null);

  // List of all subtitle tracks
  const subTracks = useMemo(() => tracks.filter((t) => t.type === "sub"), [tracks]);
  const activeTrack = useMemo(() => subTracks.find((t) => t.selected), [subTracks]);
  const mediaPath = mediaInfo?.path;

  // Currently displayed track in the selector
  const currentDisplayedTrack = useMemo(() => {
    if (selectedTrackId !== null) {
      const found = subTracks.find((t) => t.id === selectedTrackId);
      if (found) return found;
    }
    return activeTrack || subTracks[0] || null;
  }, [subTracks, selectedTrackId, activeTrack]);

  /**
   * Run full track analysis via FFmpeg and subtitle parsing with caching.
   */
  const handleAnalyzeTrack = useCallback(
    async (targetId?: number) => {
      const trackId =
        targetId ??
        selectedTrackId ??
        activeTrack?.id ??
        (subTracks.length > 0 ? subTracks[0].id : null);

      if (trackId === null || trackId === undefined) return;

      const cacheKey = `${mediaPath || ""}:${trackId}`;
      // Increment counter BEFORE checking cache to invalidate any
      // pending slow FFmpeg calls from the previous track.
      const seq = ++analyzeSeqRef.current;
      activeTargetKeyRef.current = cacheKey;

      // If data is already cached — load immediately without delays or spinners
      if (globalSubtitlesCache.has(cacheKey)) {
        const cached = globalSubtitlesCache.get(cacheKey)!;
        setAnalyzeError(null);
        setLines(cached);
        setIsAnalyzing(false);
        const trk = subTracks.find((t) => t.id === trackId);
        setAnalyzedTrackTitle(trk ? trk.title || dict.subtitlesSearch.defaultTrackName(trk.id) : "");
        return;
      }

      setIsAnalyzing(true);
      setAnalyzeError(null);
      try {
        const result = await invoke<SubtitleLine[]>("analyze_subtitle_track", {
          trackId,
        });
        // If the user already selected another track while FFmpeg was running — ignore.
        if (
          analyzeSeqRef.current !== seq ||
          activeTargetKeyRef.current !== cacheKey
        ) {
          return;
        }
        const validLines = (result || [])
          .slice()
          .sort((a, b) => a.start - b.start || a.index - b.index);
        setLines(validLines);
        globalSubtitlesCache.set(cacheKey, validLines);
        const trk = subTracks.find((t) => t.id === trackId);
        setAnalyzedTrackTitle(trk ? trk.title || dict.subtitlesSearch.defaultTrackName(trk.id) : "");
      } catch (err) {
        if (
          analyzeSeqRef.current !== seq ||
          activeTargetKeyRef.current !== cacheKey
        ) {
          return;
        }
        console.error("Ошибка анализа дорожки субтитров:", err);
        setLines([]);
        setAnalyzeError(
          typeof err === "string" && err
            ? err
            : dict.subtitlesSearch.notFound
        );
      } finally {
        if (
          analyzeSeqRef.current === seq &&
          activeTargetKeyRef.current === cacheKey
        ) {
          setIsAnalyzing(false);
        }
      }
    },
    [selectedTrackId, activeTrack?.id, subTracks, mediaPath, dict]
  );

  // 1. Reset cache and state when media file changes.
  // Also runs on initial mount, loading a fresh track list.
  useEffect(() => {
    if (mediaPath !== lastMediaFilePath) {
      globalSubtitlesCache.clear();
      lastMediaFilePath = mediaPath || null;
      analyzeSeqRef.current++;
      setLines([]);
      setAnalyzeError(null);
      setSelectedTrackId(null);
      setAnalyzedTrackTitle("");
      setIsAnalyzing(false);
      activeTargetKeyRef.current = null;
      lastAnalyzedTargetRef.current = null;
    }
    loadTracks();
  }, [mediaPath, loadTracks]);

  // 2. Pick up external track switching (V hotkey, context menu)
  // while the modal is open: sync modal with the active player track.
  const prevActiveTrackIdRef = useRef<number | undefined>(activeTrack?.id);
  useEffect(() => {
    const curActiveId = activeTrack?.id;
    const prevActiveId = prevActiveTrackIdRef.current;
    prevActiveTrackIdRef.current = curActiveId;

    if (
      curActiveId !== undefined &&
      prevActiveId !== undefined &&
      curActiveId !== prevActiveId
    ) {
      setSelectedTrackId(curActiveId);
    }
  }, [activeTrack?.id]);

  // 3. Automatic analysis of target track (on modal open, track arrival, or switch)
  useEffect(() => {
    if (!mediaPath || subTracks.length === 0) return;

    const targetId =
      selectedTrackId !== null && subTracks.some((t) => t.id === selectedTrackId)
        ? selectedTrackId
        : (activeTrack?.id ?? subTracks[0].id);

    const targetKey = `${mediaPath}:${targetId}`;
    if (lastAnalyzedTargetRef.current === targetKey) return;

    lastAnalyzedTargetRef.current = targetKey;
    if (selectedTrackId !== targetId) {
      setSelectedTrackId(targetId);
    }
    handleAnalyzeTrack(targetId);
  }, [
    mediaPath,
    subTracks,
    activeTrack?.id,
    selectedTrackId,
    handleAnalyzeTrack,
  ]);

  /**
   * User track selection in menu: switch in player and auto-analyze.
   */
  const handleSelectTrack = useCallback(
    (trackId: number) => {
      setSelectedTrackId(trackId);
      selectSubTrack(trackId);
      if (mediaPath) {
        lastAnalyzedTargetRef.current = `${mediaPath}:${trackId}`;
      }
      handleAnalyzeTrack(trackId);
    },
    [selectSubTrack, handleAnalyzeTrack, mediaPath]
  );

  /** Disable subtitles in the player. */
  const handleDisableTracks = useCallback(async () => {
    await disableSubtitles();
  }, [disableSubtitles]);

  /** Force re-analysis of the selected track. */
  const handleReanalyze = useCallback(() => {
    const targetId =
      selectedTrackId ??
      activeTrack?.id ??
      (subTracks.length > 0 ? subTracks[0].id : null);
    if (targetId !== null && targetId !== undefined) {
      const cacheKey = `${mediaPath || ""}:${targetId}`;
      globalSubtitlesCache.delete(cacheKey);
      if (mediaPath) {
        lastAnalyzedTargetRef.current = `${mediaPath}:${targetId}`;
      }
      handleAnalyzeTrack(targetId);
    }
  }, [selectedTrackId, activeTrack, subTracks, handleAnalyzeTrack, mediaPath]);

  // Pull current timing offset when opening the modal.
  useEffect(() => {
    invoke<number>("get_sub_delay")
      .then((d) => setSubDelayState(Number.isFinite(d) ? d : 0))
      .catch(() => {});
  }, []);

  /**
   * Step subtitle timing offset. Positive — cues later, negative — earlier.
   */
  const handleStepSubDelay = useCallback(
    (step: number) => {
      setSubDelayState((prev) => {
        const next = Math.max(-10, Math.min(10, Math.round((prev + step) * 100) / 100));
        invoke("set_sub_delay", { delay: next }).catch(console.error);
        const valStr = `${next > 0 ? "+" : ""}${next.toFixed(2)}`;
        window.dispatchEvent(
          new CustomEvent("show-osd", {
            detail: dict.osd.subtitleDelay(valStr),
          })
        );
        return next;
      });
    },
    [dict]
  );

  /**
   * Load an external subtitle file from the search modal.
   * Backend activates the track automatically; list refresh picks it up,
   * and the sync effect analyzes it.
   */
  const handleLoadExternalSubtitles = useCallback(async () => {
    try {
      const file = await open({
        multiple: false,
        filters: [
          {
            name: dict.subtitlesSearch.fileFilterName,
            extensions: ["srt", "ass", "ssa", "vtt", "sub", "idx", "sup"],
          },
        ],
      });
      if (!file) return;
      await invoke("load_subtitle_file", { path: file });
      await loadTracks();
    } catch (e) {
      console.error("Ошибка загрузки внешних субтитров:", e);
    }
  }, [dict, loadTracks]);

  return {
    lines,
    isAnalyzing,
    analyzeError,
    subTracks,
    activeTrack,
    currentDisplayedTrack,
    selectedTrackId,
    analyzedTrackTitle,
    mediaPath,
    subDelay,
    handleAnalyzeTrack,
    handleSelectTrack,
    handleDisableTracks,
    handleReanalyze,
    handleStepSubDelay,
    handleLoadExternalSubtitles,
  };
}
