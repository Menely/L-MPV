import { createContext, useContext, useState, useEffect, ReactNode, useRef, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { save } from "@tauri-apps/plugin-dialog";
import { getDict, getEffectiveLocale } from "../i18n";
import { playbackPollDelay } from "../utils/playbackPolling";
import {
  syncMediaMetadataToSmtc,
  syncPlaybackStateToSmtc,
  clearSmtc,
} from "../utils/smtcSync";

export interface PlaylistItem {
  index: number;
  filename: string;
  title: string;
  current: boolean;
}

export interface MediaInfo {
  path: string;
  duration: number;
  position: number;
  frame: number;
  frame_count: number;
  fps: number;
  width: number;
  height: number;
  video_track?: boolean;
  has_video: boolean;
  video_ready: boolean;
  video_codec: string;
  audio_codec: string;
  paused: boolean;
  speed: number;
  volume: number;
  file_size: number;
  audio_channels: string;
  audio_bitrate: number;
  video_bitrate: number;
  total_bitrate: number;
  hdr_info: string;
  dropped_frames: number;
  color_space?: string;
  bit_depth?: string;
  pixel_format?: string;
}

export interface PlaybackState {
  position: number;
  duration: number;
  frame: number;
  paused: boolean;
  speed: number;
  volume: number;
  audio_bitrate: number;
  video_bitrate: number;
  dropped_frames: number;
  stream_pos: number;
  path: string;
  video_width: number;
  video_height: number;
  video_track?: boolean;
  has_video: boolean;
  video_ready: boolean;
  current_aid: string;
  current_sid: string;
  current_vid: string;
  track_count: number;
  eof_reached?: boolean;
}

export interface Chapter {
  index: number;
  title: string;
  time: number;
}

export interface TrackInfo {
  id: number;
  type: string;
  title: string;
  lang: string;
  selected: boolean;
  codec: string;
  external?: boolean;
  external_filename?: string;
  ff_index?: number;
}

export interface TrackDownloadState {
  /** Ключ скачиваемой дорожки (`audio-<id>` или `sub-<id>`). */
  trackKey: string;
  /** Прогресс извлечения от 0 до 100. */
  progress: number;
  /** Текущий статус операции. */
  status: "running" | "completed";
}

export interface PlayerProgress {
  position: number;
  duration: number;
  frame: number;
  seeking: boolean;
  seekTarget: number | null;
}


const PlayerProgressContext = createContext<PlayerProgress>({
  position: 0,
  duration: 0,
  frame: 0,
  seeking: false,
  seekTarget: null,
});

export function usePlayerProgress() {
  return useContext(PlayerProgressContext);
}

const LiveStateContext = createContext<PlaybackState | null>(null);

export function useLiveState() {
  return useContext(LiveStateContext);
}

interface PlayerStateContextType {
  mediaInfo: MediaInfo | null;
  hasMedia: boolean;
  isIdle: boolean;
  chapters: Chapter[];
  isPlaylistOpen: boolean;
  setIsPlaylistOpen: (open: boolean) => void;
  seeking: boolean;
  seekTarget: number | null;
  seekTo: (seconds: number) => Promise<void>;
  seekBy: (deltaSeconds: number) => Promise<void>;
  togglePause: () => Promise<void>;
  /** Прямая установка паузы (true — пауза, false — воспроизведение). */
  setPause: (paused: boolean) => Promise<void>;
  setVolume: (vol: number) => void;
  tracks: TrackInfo[];
  loadTracks: () => Promise<void>;
  selectAudioTrack: (trackId: number) => Promise<void>;
  selectSubTrack: (trackId: number) => Promise<void>;
  disableSubtitles: () => Promise<void>;
  cycleAudioTrack: () => Promise<void>;
  cycleSubTrack: () => Promise<void>;
  /** Находится ли окно в полноэкранном режиме. */
  isFullscreen: boolean;
  /** Безопасное переключение полноэкранного режима с учётом развёрнутого окна. */
  toggleFullscreen: () => Promise<void>;
  /** Ключ дорожки, которая сейчас извлекается (напр. 'audio-1' или 'sub-2'). */
  downloadingTrackKey: string | null;
  /** Детальное состояние выкачивания дорожки (ключ, проценты, статус завершения). */
  trackDownloadState: TrackDownloadState | null;
  /** Скачивается ли в данный момент аудиодорожка. */
  isAudioDownloading: boolean;
  /** Скачиваются ли в данный момент субтитры. */
  isSubDownloading: boolean;
  /** Функция скачивания (извлечения) выбранной дорожки в файл. */
  handleDownloadTrack: (track: TrackInfo) => Promise<void>;
  /** Отмена активного скачивания (извлечения) дорожки. */
  handleCancelDownloadTrack: (trackKey: string) => Promise<void>;
  /** Список элементов плейлиста. */
  playlist: PlaylistItem[];
  /** Обновление элементов плейлиста из бэкенда. */
  refreshPlaylist: () => Promise<void>;
  /** Локальное/оптимистичное обновление плейлиста. */
  setPlaylist: React.Dispatch<React.SetStateAction<PlaylistItem[]>>;
  /**
   * Продлевает таймер скрытия интерфейса, если он уже виден прямо сейчас.
   * Если интерфейс скрыт (isIdle), не будит его.
   */
  prolongControlsIfActive: () => void;
}

const PlayerStateContext = createContext<PlayerStateContextType>({
  mediaInfo: null,
  hasMedia: false,
  isIdle: false,
  chapters: [],
  isPlaylistOpen: false,
  setIsPlaylistOpen: () => {},
  seeking: false,
  seekTarget: null,
  seekTo: async () => {},
  seekBy: async () => {},
  togglePause: async () => {},
  setPause: async () => {},
  setVolume: () => {},
  tracks: [],
  loadTracks: async () => {},
  selectAudioTrack: async () => {},
  selectSubTrack: async () => {},
  disableSubtitles: async () => {},
  cycleAudioTrack: async () => {},
  cycleSubTrack: async () => {},
  isFullscreen: false,
  toggleFullscreen: async () => {},
  downloadingTrackKey: null,
  trackDownloadState: null,
  isAudioDownloading: false,
  isSubDownloading: false,
  handleDownloadTrack: async () => {},
  handleCancelDownloadTrack: async () => {},
  playlist: [],
  refreshPlaylist: async () => {},
  setPlaylist: () => {},
  prolongControlsIfActive: () => {},
});

export function PlayerStateProvider({ children }: { children: ReactNode }) {
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [liveState, setLiveState] = useState<PlaybackState | null>(null);
  const [progress, setProgress] = useState<PlayerProgress>({
    position: 0,
    duration: 0,
    frame: 0,
    seeking: false,
    seekTarget: null,
  });
  const [hasMedia, setHasMedia] = useState(false);
  const [isIdle, setIsIdle] = useState(false);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [playlist, setPlaylist] = useState<PlaylistItem[]>([]);
  const [isPlaylistOpen, setIsPlaylistOpen] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [seekTarget, setSeekTarget] = useState<number | null>(null);
  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const tracksRef = useRef<TrackInfo[]>([]);
  const tracksMediaPathRef = useRef<string>("");
  const tracksLoadSeqRef = useRef<number>(0);
  const seekingRef = useRef(false);
  const seekTargetRef = useRef<number | null>(null);
  const seekTimestampRef = useRef<number>(0);
  const seekTimeoutIdRef = useRef<number | null>(null);
  const idleTimer = useRef<number | null>(null);
  const currentPathRef = useRef<string>("");
  const currentAidRef = useRef<string>("");
  const currentSidRef = useRef<string>("");
  const currentVidRef = useRef<string>("");
  const trackCountRef = useRef<number>(0);
  const mediaInfoRef = useRef<MediaInfo | null>(null);
  const mediaInfoLoadSeqRef = useRef<number>(0);
  const playlistLoadSeqRef = useRef<number>(0);

  const refreshMediaInfo = useCallback(async (expectedPath?: string) => {
    const reqSeq = ++mediaInfoLoadSeqRef.current;
    const targetPath = expectedPath ?? currentPathRef.current;
    try {
      const latestInfo = await invoke<MediaInfo>("get_media_info");
      if (
        reqSeq !== mediaInfoLoadSeqRef.current ||
        !latestInfo.path ||
        (targetPath && latestInfo.path !== targetPath) ||
        latestInfo.path !== currentPathRef.current
      ) {
        return;
      }
      setMediaInfo((prev) => {
        const effectiveWidth =
          latestInfo.width > 0 ? latestInfo.width : (prev?.width ?? 0);
        const effectiveHeight =
          latestInfo.height > 0 ? latestInfo.height : (prev?.height ?? 0);
        const hasVideoDimensions = effectiveWidth > 0 && effectiveHeight > 0;
        const next: MediaInfo = {
          ...(prev ?? latestInfo),
          ...latestInfo,
          duration:
            latestInfo.duration > 0 ? latestInfo.duration : (prev?.duration ?? 0),
          width: effectiveWidth,
          height: effectiveHeight,
          video_ready: Boolean(
            (latestInfo.video_ready || prev?.video_ready) && hasVideoDimensions
          ),
        };
        mediaInfoRef.current = next;
        return next;
      });
    } catch (e) {
      console.error("Ошибка обновления метаданных медиафайла", e);
    }
  }, []);

  const loadTracks = useCallback(async () => {
    const reqSeq = ++tracksLoadSeqRef.current;
    const expectedPath = currentPathRef.current;
    try {
      const t = await invoke<TrackInfo[]>("get_tracks");
      if (
        reqSeq !== tracksLoadSeqRef.current ||
        expectedPath !== currentPathRef.current
      ) {
        return;
      }
      const prev = tracksRef.current;
      const isSame =
        tracksMediaPathRef.current === expectedPath &&
        prev.length === t.length &&
        prev.every(
          (p, i) =>
            p.id === t[i].id &&
            p.selected === t[i].selected &&
            p.type === t[i].type &&
            p.title === t[i].title &&
            p.lang === t[i].lang &&
            p.codec === t[i].codec &&
            Boolean(p.external) === Boolean(t[i].external) &&
            (p.external_filename ?? "") === (t[i].external_filename ?? "") &&
            (p.ff_index ?? null) === (t[i].ff_index ?? null)
        );
      if (!isSame) {
        tracksMediaPathRef.current = expectedPath;
        tracksRef.current = t;
        setTracks(t);
      }
    } catch (e) {
      console.error("Ошибка загрузки дорожек", e);
    }
  }, []);

  const refreshPlaylist = useCallback(async () => {
    const reqSeq = ++playlistLoadSeqRef.current;
    try {
      const items = await invoke<PlaylistItem[]>("get_playlist");
      if (reqSeq !== playlistLoadSeqRef.current) return;
      setPlaylist(items);
    } catch (e) {
      console.error("Ошибка обновления плейлиста в контексте:", e);
    }
  }, []);

  // Синхронизация плейлиста по событию бэкенда playlist-updated.
  // Заодно обновляем дорожки: фоновая задача open_file добавляет внешние
  // субтитры/аудио уже после первого get_tracks, без этого список отставал.
  useEffect(() => {
    let isMounted = true;
    let unlistenFn: (() => void) | null = null;

    listen("playlist-updated", () => {
      if (isMounted) {
        refreshPlaylist();
        loadTracks();
        // Пробуждаем цикл поллинга от 1-секундного сна на паузе: события
        // (новые дорожки, конец загрузки плейлиста) должны сразу попасть в UI.
        window.dispatchEvent(new Event("l-mpv-force-poll"));
      }
    })
      .then((unlisten) => {
        if (!isMounted) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch((e) => {
        console.error("Ошибка подписки на playlist-updated в контексте:", e);
      });

    return () => {
      isMounted = false;
      if (unlistenFn) {
        unlistenFn();
      }
    };
  }, [refreshPlaylist, loadTracks]);

  // Очистка состояния дорожек и плейлиста при переходе в пустое состояние (!hasMedia).
  // При появлении медиа (hasMedia === true) первичный опрос дорожек и плейлиста уже выполняется внутри fetchState.
  useEffect(() => {
    if (!hasMedia) {
      tracksLoadSeqRef.current += 1;
      tracksMediaPathRef.current = "";
      tracksRef.current = [];
      setTracks([]);
      setPlaylist([]);
      currentAidRef.current = "";
      currentSidRef.current = "";
      currentVidRef.current = "";
      trackCountRef.current = 0;
    }
  }, [hasMedia]);

  // Обработка idle (бездействия мыши)
  const lastActivityTimeRef = useRef<number>(0);
  const isIdleRef = useRef<boolean>(false);

  useEffect(() => {
    isIdleRef.current = isIdle;
  }, [isIdle]);

  /**
   * Продлевает показ интерфейса только в том случае, если он уже виден прямо сейчас.
   * Если интерфейс скрыт (isIdle === true), ничего не делает (не будит контролы).
   * Применяется при интерактивной перемотке стрелками клавиатуры.
   */
  const prolongControlsIfActive = useCallback(() => {
    if (isIdleRef.current) {
      return;
    }

    if (idleTimer.current) window.clearTimeout(idleTimer.current);

    idleTimer.current = window.setTimeout(() => {
      const currentUIOpen = !!document.querySelector(
        "[data-liquid-glass-menu], .track-popover, .controls-overflow, .modal, .settings-side-panel, .context-menu, .playlist-drawer, .chapters-modal-overlay, .subtitles-modal-overlay"
      );
      const isDragging = !!document.querySelector("[data-liquid-glass-drag], .timeline--dragging");
      if (!currentUIOpen && !isDragging) {
        isIdleRef.current = true;
        setIsIdle(true);
      } else {
        // The overlay may close after this callback. Keep a pending check alive.
        window.dispatchEvent(new Event("l-mpv-idle-recheck"));
      }
    }, 3000);
  }, []);

  useEffect(() => {
    const startIdleTimer = (delayMs: number = 3000) => {
      if (idleTimer.current) window.clearTimeout(idleTimer.current);

      idleTimer.current = window.setTimeout(() => {
        const currentUIOpen = !!document.querySelector(
          "[data-liquid-glass-menu], .track-popover, .controls-overflow, .modal, .settings-side-panel, .context-menu, .playlist-drawer, .chapters-modal-overlay, .subtitles-modal-overlay"
        );
        const isDragging = !!document.querySelector("[data-liquid-glass-drag], .timeline--dragging");
        if (!currentUIOpen && !isDragging) {
          isIdleRef.current = true;
          setIsIdle(true);
        } else {
          startIdleTimer(300);
        }
      }, delayMs);
    };

    const handleActivity = (e?: Event) => {
      const now = Date.now();
      if (e?.type === "mousemove" && now - lastActivityTimeRef.current < 120) {
        return;
      }
      lastActivityTimeRef.current = now;

      isIdleRef.current = false;
      setIsIdle(false);

      // Проверяем, открыты ли какие-либо модальные окна или всплывающие меню
      const isAnyUIOpen = !!document.querySelector(
        "[data-liquid-glass-menu], .track-popover, .controls-overflow, .modal, .settings-side-panel, .context-menu, .playlist-drawer, .chapters-modal-overlay, .subtitles-modal-overlay"
      );

      // Продолжаем проверять после закрытия оверлея, даже без движения мыши.
      if (isAnyUIOpen) {
        startIdleTimer(3000);
        return;
      }

      // При клике по кнопке снимаем фокус асинхронно, чтобы не ломать событие click и убрать залипание
      if (e?.type === "mousedown") {
        const el = e.target as HTMLElement | null;
        if (el?.tagName === "BUTTON" || el?.closest("button")) {
          const btn = (el.closest("button") || el) as HTMLElement;
          requestAnimationFrame(() => {
            btn.blur();
          });
        }
      }

      startIdleTimer(3000);
    };

    const handleMouseLeave = () => {
      startIdleTimer(1200);
    };

    const handleRecheck = () => startIdleTimer(300);

    window.addEventListener("mousemove", handleActivity);
    window.addEventListener("mousedown", handleActivity);
    window.addEventListener("wheel", handleActivity);
    document.addEventListener("mouseleave", handleMouseLeave);
    window.addEventListener("blur", handleMouseLeave);
    window.addEventListener("l-mpv-idle-recheck", handleRecheck);
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) handleMouseLeave();
    }).catch(() => () => {});

    return () => {
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("mousedown", handleActivity);
      window.removeEventListener("wheel", handleActivity);
      document.removeEventListener("mouseleave", handleMouseLeave);
      window.removeEventListener("blur", handleMouseLeave);
      window.removeEventListener("l-mpv-idle-recheck", handleRecheck);
      void unlistenFocus.then(unlisten => unlisten());
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    };
  }, []);

  const hasMediaInfoRef = useRef(false);
  const isResumingRef = useRef(false);
  const lastSavedPositionRef = useRef<number>(0);
  const lastSavedPausedRef = useRef<boolean>(true);
  const lastSaveTimeRef = useRef<number>(0);
  const currentPositionRef = useRef<number>(0);
  const eofReachedRef = useRef<boolean>(false);
  // Пока громкость дебаунсится (invoke ещё не ушёл), опрос не должен
  // затирать оптимистичное значение старым значением из бэкенда.
  const pendingVolumeRef = useRef<number | null>(null);

  // Оптимизированный последовательный цикл поллинга с защитой от параллельных вызовов и коалесценцией force-poll
  useEffect(() => {
    let timerId: number | null = null;
    let resumeTimerId: number | null = null;
    let isCancelled = false;
    let isFetching = false;
    let pendingForcePoll = false;

    const clearPollTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = (delay: number) => {
      if (isCancelled) return;
      clearPollTimer();
      timerId = window.setTimeout(fetchState, delay);
    };

    const fetchState = async () => {
      if (isCancelled) return;
      if (isFetching) {
        // Если опрос уже выполняется, запоминаем запрос на немедленный повтор после завершения текущего цикла
        pendingForcePoll = true;
        return;
      }

      isFetching = true;
      clearPollTimer();
      let nextDelay = 100;
      try {
        const dynState = await invoke<PlaybackState>("get_playback_state");
        if (isCancelled) return;
        nextDelay = playbackPollDelay(dynState, hasMediaInfoRef.current);
        
        if (!hasMediaInfoRef.current || dynState.path !== currentPathRef.current) {
          const fullInfo = await invoke<MediaInfo>("get_media_info");
          if (isCancelled) return;
          if (fullInfo.path !== "") {
            const effectiveDuration = fullInfo.duration> 0
              ? fullInfo.duration
              : (dynState.duration> 0 ? dynState.duration : 0);
            fullInfo.duration = effectiveDuration;

            const pathChanged = currentPathRef.current !== fullInfo.path;
            currentPathRef.current = fullInfo.path;
            if (pathChanged) {
              playlistLoadSeqRef.current += 1;
              setPlaylist([]);
            }
            if (pathChanged || tracksMediaPathRef.current !== fullInfo.path) {
              tracksLoadSeqRef.current += 1;
              tracksMediaPathRef.current = fullInfo.path;
              tracksRef.current = [];
              setTracks([]);
            }
            currentAidRef.current = dynState.current_aid;
            currentSidRef.current = dynState.current_sid;
            currentVidRef.current = dynState.current_vid;
            trackCountRef.current = dynState.track_count;
            mediaInfoLoadSeqRef.current += 1;
            // Metadata is initialized even for live streams with no known duration.
            hasMediaInfoRef.current = true;
            currentPositionRef.current = fullInfo.position;
            const effectiveWidth = fullInfo.width> 0 ? fullInfo.width : 0;
            const effectiveHeight = fullInfo.height> 0 ? fullInfo.height : 0;
            const hasVideoDimensions = effectiveWidth> 0 && effectiveHeight> 0;

            fullInfo.width = effectiveWidth;
            fullInfo.height = effectiveHeight;
            fullInfo.video_ready = Boolean(fullInfo.video_ready && hasVideoDimensions);
            mediaInfoRef.current = fullInfo;
            setMediaInfo(fullInfo);
            setHasMedia(true);
            if (hasVideoDimensions) {
              invoke("set_window_aspect_ratio", {
                ratio: effectiveWidth / effectiveHeight,
              }).catch(() => {});
            } else {
              invoke("reset_window_aspect_ratio").catch(() => {});
            }
            // Внешние дорожки загружает фоновый поток lmpv-open-bg (playback.rs).
            // Повторный вызов здесь создавал дублирование дорожек и лишний I/O.
            // Список дорожек будет обновлён через событие playlist-updated.
            loadTracks();
            setProgress({
              position: fullInfo.position,
              duration: effectiveDuration,
              frame: fullInfo.frame,
              seeking: false,
              seekTarget: null,
            });
            const chaps = await invoke<Chapter[]>("get_chapters").catch(() => []);
            if (isCancelled) return;
            setChapters(chaps);
            refreshPlaylist();

            // Resume выполняет бэкенд (mpv `start` в open_file/playlist_next/prev/play_index):
            // второй seek здесь приводил к повторной буферизации. Локально лишь
            // фиксируем позицию и блокируем автосейв на время инициализации.
            isResumingRef.current = true;
            lastSavedPositionRef.current = fullInfo.position;
            // Предотвращаем ложное срабатывание автосохранения во время инициализации
            if (resumeTimerId !== null) {
              window.clearTimeout(resumeTimerId);
            }
            resumeTimerId = window.setTimeout(() => {
              resumeTimerId = null;
              isResumingRef.current = false;
            }, 300);
          } else {
            currentPathRef.current = "";
            currentPositionRef.current = 0;
            hasMediaInfoRef.current = false;
            mediaInfoRef.current = null;
            mediaInfoLoadSeqRef.current += 1;
            tracksLoadSeqRef.current += 1;
            tracksMediaPathRef.current = "";
            tracksRef.current = [];
            setTracks([]);
            setMediaInfo(null);
            setHasMedia(false);
            setChapters([]);
            setPlaylist([]);
            setProgress({
              position: 0,
              duration: 0,
              frame: 0,
              seeking: false,
              seekTarget: null,
            });
            invoke("reset_window_aspect_ratio").catch(() => {});
          }
        } else {
          // Отслеживаем изменения дорожек через поллинг (смена audio/sub/video,
          // появление дорожек демуксером или добавление внешних дорожек).
          const aidChanged =
            dynState.current_aid !== currentAidRef.current;
          const sidChanged =
            dynState.current_sid !== currentSidRef.current;
          const vidChanged =
            dynState.current_vid !== currentVidRef.current;
          const countChanged =
            dynState.track_count !== trackCountRef.current;
          const tracksMissing =
            tracksRef.current.length === 0 && dynState.track_count> 0;

          if (
            aidChanged ||
            sidChanged ||
            vidChanged ||
            countChanged ||
            tracksMissing
          ) {
            currentAidRef.current = dynState.current_aid;
            currentSidRef.current = dynState.current_sid;
            currentVidRef.current = dynState.current_vid;
            trackCountRef.current = dynState.track_count;
            loadTracks();
            if (aidChanged || vidChanged) {
              void refreshMediaInfo(dynState.path);
            }
          }

          // Проверяем, доехал ли mpv до цели seek или истек таймаут
          if (seekingRef.current && seekTargetRef.current !== null) {
            const isTargetReached = Math.abs(dynState.position - seekTargetRef.current) < 2.0;
            const isTimedOut = Date.now() - seekTimestampRef.current> 1000;
            if (isTargetReached || isTimedOut) {
              if (seekTimeoutIdRef.current !== null) {
                window.clearTimeout(seekTimeoutIdRef.current);
                seekTimeoutIdRef.current = null;
              }
              seekingRef.current = false;
              seekTargetRef.current = null;
              setSeeking(false);
              setSeekTarget(null);
            }
          }

          setLiveState(dynState);

          const curPos = seekingRef.current && seekTargetRef.current !== null
            ? seekTargetRef.current
            : dynState.position;

          currentPositionRef.current = curPos;
          eofReachedRef.current = !!dynState.eof_reached;

          // Актуальная длительность из динамического состояния или сохраненной информации
          const curDur = dynState.duration> 0
            ? dynState.duration
            : (mediaInfoRef.current?.duration || 0);

          // Если в mediaInfo длительность была 0, но в mpv контейнер дочитался (> 0):
          if (dynState.duration> 0 && (!mediaInfoRef.current || mediaInfoRef.current.duration <= 0)) {
            // A stream can initialize before container headers. Refresh static
            // metadata once when duration becomes available, not on every poll.
            const completedInfo = await invoke<MediaInfo>("get_media_info").catch(() => null);
            if (isCancelled) return;
            if (completedInfo && completedInfo.path !== dynState.path) return;
            hasMediaInfoRef.current = true;
            if (mediaInfoRef.current) {
              const updatedMedia: MediaInfo = {
                ...mediaInfoRef.current,
                ...(completedInfo ?? {}),
                duration: dynState.duration,
                volume: mediaInfoRef.current.volume,
                paused: dynState.paused,
                speed: dynState.speed,
              };
              mediaInfoRef.current = updatedMedia;
              setMediaInfo(updatedMedia);
            }
            // Подгружаем главы, так как при первой инициализации контейнер мог быть не готов
            invoke<Chapter[]>("get_chapters").then(chaps => {
              if (!isCancelled && chaps && chaps.length> 0) setChapters(chaps);
            }).catch(() => {});
          }

          setProgress({
            position: curPos,
            duration: curDur,
            frame: dynState.frame,
            seeking: seekingRef.current,
            seekTarget: seekTargetRef.current,
          });

          // Обновляем mediaInfo только при изменении значимых свойств
          const currentMedia = mediaInfoRef.current;
          if (currentMedia && dynState.path === currentPathRef.current) {
            const isPausedChanged = currentMedia.paused !== dynState.paused;
            const isSpeedChanged = currentMedia.speed !== dynState.speed;
            // Пока очередь громкости не отправлена — backend ещё хранит старое
            // значение, оптимистичное UI не затираем.
            const isVolumeChanged = pendingVolumeRef.current === null
              && currentMedia.volume !== dynState.volume;

            // Новые валидные размеры (защита от сброса в 0)
            const targetWidth =
              dynState.video_width> 0
                ? dynState.video_width
                : currentMedia.width;
            const targetHeight =
              dynState.video_height> 0
                ? dynState.video_height
                : currentMedia.height;
            const isSizeChanged =
              (dynState.video_width> 0 &&
                dynState.video_width !== currentMedia.width) ||
              (dynState.video_height> 0 &&
                dynState.video_height !== currentMedia.height);

            const nextVideoTrack =
              dynState.video_track !== undefined
                ? dynState.video_track
                : currentMedia.video_track;
            const isVideoStatusChanged =
              (dynState.video_track !== undefined &&
                currentMedia.video_track !== dynState.video_track) ||
              currentMedia.has_video !== dynState.has_video ||
              (dynState.video_ready && !currentMedia.video_ready);

            if (
              isPausedChanged ||
              isSpeedChanged ||
              isVolumeChanged ||
              isSizeChanged ||
              isVideoStatusChanged
            ) {
              const updated: MediaInfo = {
                ...currentMedia,
                paused: dynState.paused,
                speed: dynState.speed,
                volume: pendingVolumeRef.current ?? dynState.volume,
                width: targetWidth,
                height: targetHeight,
                video_track: nextVideoTrack,
                has_video: dynState.has_video,
                video_ready: Boolean(
                  dynState.video_ready ||
                  (currentMedia.video_ready && targetWidth> 0 && targetHeight> 0)
                ),
                audio_bitrate: dynState.audio_bitrate,
                video_bitrate: dynState.video_bitrate,
                dropped_frames: dynState.dropped_frames,
                position: curPos,
                frame: dynState.frame,
              };
              mediaInfoRef.current = updated;
              setMediaInfo(updated);
            }
          }
        }
      } catch (err) {
        nextDelay = 1000;
      } finally {
        isFetching = false;
        if (!isCancelled) {
          if (pendingForcePoll) {
            pendingForcePoll = false;
            scheduleNext(0);
          } else {
            scheduleNext(nextDelay);
          }
        }
      }
    };

    void fetchState();

    const handleForcePoll = () => {
      if (isCancelled) return;
      if (isFetching) {
        pendingForcePoll = true;
        return;
      }
      clearPollTimer();
      void fetchState();
    };
    window.addEventListener("l-mpv-force-poll", handleForcePoll);

    return () => {
      isCancelled = true;
      clearPollTimer();
      if (resumeTimerId !== null) {
        window.clearTimeout(resumeTimerId);
        resumeTimerId = null;
      }
      if (seekTimeoutIdRef.current !== null) {
        window.clearTimeout(seekTimeoutIdRef.current);
        seekTimeoutIdRef.current = null;
      }
      window.removeEventListener("l-mpv-force-poll", handleForcePoll);
    };
  }, [loadTracks, refreshPlaylist, refreshMediaInfo]);

  // ─── Единая точка входа для seek ───
  const seekTo = useCallback(async (seconds: number) => {
    if (seekTimeoutIdRef.current !== null) {
      window.clearTimeout(seekTimeoutIdRef.current);
      seekTimeoutIdRef.current = null;
    }

    seekingRef.current = true;
    seekTargetRef.current = seconds;
    currentPositionRef.current = seconds;
    seekTimestampRef.current = Date.now();
    setSeeking(true);
    setSeekTarget(seconds);
    setProgress(prev => ({ ...prev, position: seconds, seeking: true, seekTarget: seconds }));

    // Страховочный таймер: гарантированно сбрасываем seeking через 1200 мс
    seekTimeoutIdRef.current = window.setTimeout(() => {
      if (seekingRef.current) {
        seekingRef.current = false;
        seekTargetRef.current = null;
        setSeeking(false);
        setSeekTarget(null);
      }
      seekTimeoutIdRef.current = null;
    }, 1200);

    try {
      await invoke("seek_absolute", { seconds });
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    } catch (e) {
      // При ошибке немедленно сбрасываем seeking
      if (seekTimeoutIdRef.current !== null) {
        window.clearTimeout(seekTimeoutIdRef.current);
        seekTimeoutIdRef.current = null;
      }
      seekingRef.current = false;
      seekTargetRef.current = null;
      setSeeking(false);
      setSeekTarget(null);
      setProgress(prev => ({ ...prev, seeking: false, seekTarget: null }));
    }
  }, []);

  // ─── Относительная быстрая перемотка с мгновенным UI ───
  const seekBy = useCallback(async (deltaSeconds: number) => {
    if (seekTimeoutIdRef.current !== null) {
      window.clearTimeout(seekTimeoutIdRef.current);
      seekTimeoutIdRef.current = null;
    }

    const dur = mediaInfoRef.current?.duration || 0;
    const cur = currentPositionRef.current;
    const target = dur> 0
      ? Math.max(0, Math.min(dur, cur + deltaSeconds))
      : Math.max(0, cur + deltaSeconds);

    currentPositionRef.current = target;
    seekingRef.current = true;
    seekTargetRef.current = target;
    seekTimestampRef.current = Date.now();
    setSeeking(true);
    setSeekTarget(target);
    setProgress(prev => ({
      ...prev,
      position: target,
      seeking: true,
      seekTarget: target,
    }));

    // Пробуждаем поллинг, чтобы на паузе не ждать секунду
    window.dispatchEvent(new Event("l-mpv-force-poll"));

    // Страховочный таймер сброса флага seeking
    seekTimeoutIdRef.current = window.setTimeout(() => {
      if (seekingRef.current) {
        seekingRef.current = false;
        seekTargetRef.current = null;
        setSeeking(false);
        setSeekTarget(null);
      }
      seekTimeoutIdRef.current = null;
    }, 1200);

    try {
      await invoke("seek", { seconds: deltaSeconds });
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    } catch (e) {
      console.error("Ошибка относительной перемотки:", e);
      if (seekTimeoutIdRef.current !== null) {
        window.clearTimeout(seekTimeoutIdRef.current);
        seekTimeoutIdRef.current = null;
      }
      seekingRef.current = false;
      seekTargetRef.current = null;
      setSeeking(false);
      setSeekTarget(null);
      setProgress(prev => ({
        ...prev,
        seeking: false,
        seekTarget: null,
      }));
    }
  }, []);

  // ─── Переключение паузы ───
  const togglePause = useCallback(async () => {
    const dur = mediaInfoRef.current?.duration || 0;
    const isAtEnd = dur> 0 && (
      eofReachedRef.current ||
      currentPositionRef.current>= dur - 0.3
    );

    // Мгновенно обновляем UI локально (оптимистично)
    setMediaInfo(prev => {
      if (!prev) return null;
      const nextPaused = isAtEnd ? false : !prev.paused;
      const next = { ...prev, paused: nextPaused };
      mediaInfoRef.current = next;
      return next;
    });

    if (isAtEnd) {
      currentPositionRef.current = 0;
      eofReachedRef.current = false;
      setProgress(prev => ({ ...prev, position: 0, frame: 0 }));
    }

    try {
      await invoke("toggle_pause");
      // Пробуждаем цикл поллинга от 1-секундной "спячки"
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    } catch (e) {
      console.error(e);
    }
  }, []);

  // ─── Прямая установка паузы ───
  const setPause = useCallback(async (paused: boolean) => {
    setMediaInfo(prev => {
      if (!prev) return null;
      if (prev.paused === paused) return prev;
      const next = { ...prev, paused };
      mediaInfoRef.current = next;
      return next;
    });

    try {
      await invoke("set_pause", { paused });
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    } catch (e) {
      console.error("Ошибка установки паузы:", e);
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    }
  }, []);

  // ─── Оптимистичное изменение громкости с объединением IPC ───
  // UI + localStorage — мгновенно; последняя громкость отправляется раз в окно 50 мс.
  // Колесо/драг слайдера даёт десятки событий в секунду — без объединения
  // каждое дёргает mpv + WASAPI через IPC.
  const volumeFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushVolumeRef = useRef(() => {});
  flushVolumeRef.current = () => {
    if (pendingVolumeRef.current === null) return;
    const vol = pendingVolumeRef.current;
    pendingVolumeRef.current = null;
    invoke("set_volume", { volume: vol }).catch(() => {});
  };
  useEffect(() => {
    return () => {
      if (volumeFlushTimerRef.current) clearTimeout(volumeFlushTimerRef.current);
      flushVolumeRef.current();
    };
  }, []);
  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(150, vol));
    // Мгновенное обновление UI
    setMediaInfo(prev => {
      if (!prev) return null;
      const next = { ...prev, volume: clamped };
      mediaInfoRef.current = next;
      return next;
    });
    try {
      localStorage.setItem("l-mpv-volume", clamped.toString());
    } catch (e) {
      console.error(e);
    }
    pendingVolumeRef.current = clamped;
    // Bounded coalescing: continuous input must not postpone audio indefinitely.
    if (volumeFlushTimerRef.current === null) {
      volumeFlushTimerRef.current = setTimeout(() => {
        volumeFlushTimerRef.current = null;
        flushVolumeRef.current();
      }, 50);
    }
  }, []);

  // ─── Интеграция с Taskbar Windows с фильтрацией шага ───
  const lastTaskbarRef = useRef<{ discrete: number; paused: boolean }>({ discrete: -1, paused: false });
  const [taskbarRevealTick, setTaskbarRevealTick] = useState(0);
  useEffect(() => {
    const handleRevealed = () => {
      lastTaskbarRef.current = { discrete: -1, paused: false };
      setTaskbarRevealTick((t) => t + 1);
    };
    window.addEventListener("l-mpv-window-revealed", handleRevealed);
    return () => window.removeEventListener("l-mpv-window-revealed", handleRevealed);
  }, []);
  useEffect(() => {
    const curPos = progress.position;
    const curDur = progress.duration;
    const isPaused = mediaInfo?.paused ?? true;
    if (curDur> 0) {
      const prog = curPos / curDur;
      const discrete = Math.round(prog * 500); // Дискретность 0.2%
      if (discrete !== lastTaskbarRef.current.discrete || isPaused !== lastTaskbarRef.current.paused) {
        lastTaskbarRef.current = { discrete, paused: isPaused };
        invoke("update_taskbar_progress", { progress: prog, paused: isPaused }).catch(() => {});
      }
    } else if (lastTaskbarRef.current.discrete > 0) {
      lastTaskbarRef.current = { discrete: 0, paused: true };
      invoke("update_taskbar_progress", { progress: 0.0, paused: true }).catch(() => {});
    }
  }, [progress.position, progress.duration, mediaInfo?.paused, taskbarRevealTick]);

  // ─── Автосохранение истории просмотров с передачей duration ───
  useEffect(() => {
    const curPos = progress.position;
    const curDur = progress.duration;
    const isPaused = mediaInfo?.paused ?? true;
    const path = mediaInfo?.path;

    if (!path || curDur <= 0 || isResumingRef.current) {
      if (!path) {
        lastSavedPositionRef.current = 0;
        lastSavedPausedRef.current = true;
      }
      return;
    }

    const now = Date.now();
    const posDiff = Math.abs(curPos - lastSavedPositionRef.current);
    const justPaused = isPaused && !lastSavedPausedRef.current;
    lastSavedPausedRef.current = isPaused;

    // Автосохранение срабатывает:
    // 1. При переходе на паузу (justPaused)
    // 2. При перемотке на паузе со смещением не менее 0.5 секунды
    // 3. Во время воспроизведения каждые 3 секунды или при смещении не менее 3 секунд
    const shouldSave =
      justPaused ||
      (isPaused && posDiff>= 0.5) ||
      (!isPaused && (posDiff>= 3.0 || (now - lastSaveTimeRef.current>= 3000 && posDiff>= 0.5)));

    if (shouldSave) {
      lastSavedPositionRef.current = curPos;
      lastSaveTimeRef.current = now;
      invoke("save_position", { path, position: curPos, duration: curDur }).catch(() => {});
    }
  }, [progress.position, progress.duration, mediaInfo?.path, mediaInfo?.paused]);

  // ─── Синхронизация метаданных трека и обложки с Windows SMTC ───
  useEffect(() => {
    const curPath = mediaInfo?.path;
    if (curPath) {
      void syncMediaMetadataToSmtc(curPath, mediaInfo?.duration);
    } else {
      void clearSmtc();
    }
  }, [mediaInfo?.path]);

  // ─── Синхронизация статуса воспроизведения (Play/Pause/Seek) с Windows SMTC ───
  useEffect(() => {
    if (!mediaInfo?.path) return;
    const isPlaying = !mediaInfo.paused;
    void syncPlaybackStateToSmtc(isPlaying, progress.position);
  }, [mediaInfo?.path, mediaInfo?.paused]);

  // ─── Слушатель системных мультимедиа-действий от аппаратных клавиш SMTC ───
  useEffect(() => {
    const unlistenPromise = listen<string>("smtc-action", () => {
      // При получении аппаратного события моментально форсируем обновление динамического состояния
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    });
    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Гарантированное сохранение позиции перед выгрузкой страницы или закрытием окна
  useEffect(() => {
    const handleBeforeUnload = () => {
      const curMedia = mediaInfoRef.current;
      const curPos = currentPositionRef.current;
      if (curMedia && curMedia.path && curMedia.duration> 0 && !isResumingRef.current) {
        // Сохраняем только актуальную ненулевую позицию (не затираем историю нулём при выгрузке страницы)
        if (curPos> 0) {
          invoke("save_position", {
            path: curMedia.path,
            position: curPos,
            duration: curMedia.duration,
            flush: true,
          }).catch(() => {});
        }
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  const selectAudioTrack = useCallback(async (trackId: number) => {
    try {
      setTracks(prev => {
        const next = prev.map(t => t.type === "audio" ? { ...t, selected: t.id === trackId } : t);
        tracksRef.current = next;
        return next;
      });
      await invoke("set_audio_track", { trackId });
      const t = tracksRef.current.find(x => x.type === "audio" && x.id === trackId);
      const curLoc = getEffectiveLocale();
      if (t) {
        const prefix = curLoc === "en" ? "Audio: " : "Аудио: ";
        const fallback = curLoc === "en" ? `Track ${t.id}` : `Дорожка ${t.id}`;
        invoke("show_osd", { text: `${prefix}${t.title || t.lang || fallback}` }).catch(() => {});
      } else if (trackId <= 0) {
        const offText = curLoc === "en" ? "Audio: Off" : "Аудио: Выкл";
        invoke("show_osd", { text: offText }).catch(() => {});
      }
      await loadTracks();
      await refreshMediaInfo();
      window.dispatchEvent(new Event("l-mpv-force-poll"));
    } catch (e) {
      console.error("Ошибка при выборе аудиодорожки", e);
    }
  }, [loadTracks, refreshMediaInfo]);
  
  const disableSubtitles = useCallback(async () => {
    try {
      setTracks(prev => {
        const next = prev.map(t => t.type === "sub" ? { ...t, selected: false } : t);
        tracksRef.current = next;
        return next;
      });
      await invoke("disable_subtitles");
      const curLoc = getEffectiveLocale();
      const offText = curLoc === "en" ? "Subtitles: Off" : "Субтитры: Выкл";
      invoke("show_osd", { text: offText }).catch(() => {});
      await loadTracks();
    } catch (e) {
      console.error("Ошибка при отключении субтитров", e);
    }
  }, [loadTracks]);

  const selectSubTrack = useCallback(async (trackId: number) => {
    if (trackId <= 0) {
      await disableSubtitles();
      return;
    }
    try {
      setTracks(prev => {
        const next = prev.map(t => t.type === "sub" ? { ...t, selected: t.id === trackId } : t);
        tracksRef.current = next;
        return next;
      });
      await invoke("set_subtitle_track", { trackId });
      const t = tracksRef.current.find(x => x.type === "sub" && x.id === trackId);
      if (t) {
        const curLoc = getEffectiveLocale();
        const prefix = curLoc === "en" ? "Subtitles: " : "Субтитры: ";
        const fallback = curLoc === "en" ? `Track ${t.id}` : `Дорожка ${t.id}`;
        invoke("show_osd", { text: `${prefix}${t.title || t.lang || fallback}` }).catch(() => {});
      }
      await loadTracks();
    } catch (e) {
      console.error("Ошибка при выборе дорожки субтитров", e);
    }
  }, [loadTracks, disableSubtitles]);
  
  const cycleAudioTrack = useCallback(async () => {
    const audioTracks = tracks.filter((t) => t.type === "audio");
    if (audioTracks.length === 0) return;
    const currentIdx = audioTracks.findIndex((t) => t.selected);
    const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % audioTracks.length;
    await selectAudioTrack(audioTracks[nextIdx].id);
  }, [tracks, selectAudioTrack]);

  const cycleSubTrack = useCallback(async () => {
    const subTracks = tracks.filter((t) => t.type === "sub");
    if (subTracks.length === 0) return;
    const currentIdx = subTracks.findIndex((t) => t.selected);
    const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % (subTracks.length + 1); // +1 для состояния "отключено"
    
    if (nextIdx === subTracks.length) {
      await disableSubtitles();
    } else {
      await selectSubTrack(subTracks[nextIdx].id);
    }
  }, [tracks, selectSubTrack, disableSubtitles]);

  const [isFullscreen, setIsFullscreen] = useState(false);

  // Синхронизация состояния полноэкранного режима при системных изменениях размера окна
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let isMounted = true;
    let checkVersion = 0;
    let resizeFrame = 0;

    const checkFs = async () => {
      const version = ++checkVersion;
      try {
        const fs = await appWindow.isFullscreen();
        if (isMounted && version === checkVersion) {
          setIsFullscreen(fs);
          window.dispatchEvent(new Event("resize"));
        }
      } catch (e) {
        console.error("Ошибка при проверке полноэкранного режима окна:", e);
      }
    };

    const scheduleFsCheck = () => {
      if (resizeFrame) {
        window.cancelAnimationFrame(resizeFrame);
      }
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0;
        void checkFs();
      });
    };

    void checkFs();
    const unlistenResize = appWindow.onResized(scheduleFsCheck);

    return () => {
      isMounted = false;
      checkVersion += 1;
      if (resizeFrame) {
        window.cancelAnimationFrame(resizeFrame);
      }
      unlistenResize.then((f) => f());
    };
  }, []);

  // ─── Безопасное нативное переключение полноэкранного режима ──
  const toggleFullscreen = useCallback(async () => {
    try {
      // Вызываем нативную бэкенд-команду, которая атомарно управляет
      // стилями WS_MAXIMIZE, предотвращая сжатие и смещение плеера в угол (0, 0)
      const newFs = await invoke<boolean>("toggle_fullscreen");
      setIsFullscreen(newFs);
      window.dispatchEvent(new Event("resize"));
    } catch (e) {
      console.error("Ошибка при переключении полноэкранного режима через бэкенд:", e);
      // Запасное переключение через стандартный API окна Tauri
      try {
        const appWindow = getCurrentWindow();
        const fs = await appWindow.isFullscreen();
        await appWindow.setFullscreen(!fs);
        setIsFullscreen(!fs);
      } catch (fallbackError) {
        console.error("Ошибка запасного переключения полноэкранного режима:", fallbackError);
      }
    }
  }, []);

  // ─── Скачивание и извлечение аудиодорожек и субтитров ────────
  const [trackDownloadState, setTrackDownloadState] =
    useState<TrackDownloadState | null>(null);
  const downloadClearTimerRef = useRef<number | null>(null);
  const activeDownloadCancelledRef = useRef<string | null>(null);

  const downloadingTrackKey =
    trackDownloadState?.status === "running"
      ? trackDownloadState.trackKey
      : null;

  const isAudioDownloading = useMemo(
    () => downloadingTrackKey?.startsWith("audio-") ?? false,
    [downloadingTrackKey]
  );
  const isSubDownloading = useMemo(
    () => downloadingTrackKey?.startsWith("sub-") ?? false,
    [downloadingTrackKey]
  );

  // Подписка на поток событий прогресса извлечения дорожек из FFmpeg
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    listen<{ track_key: string; progress: number; status: string }>(
      "track-extract-progress",
      (event) => {
        if (disposed) return;
        const { track_key: key, progress: rawProgress, status } = event.payload;
        if (!key) return;

        if (status === "running") {
          if (downloadClearTimerRef.current !== null) {
            window.clearTimeout(downloadClearTimerRef.current);
            downloadClearTimerRef.current = null;
          }
          setTrackDownloadState((prev) => {
            const prevProgress = prev?.trackKey === key ? prev.progress : 0;
            return {
              trackKey: key,
              progress: Math.max(prevProgress, rawProgress),
              status: "running",
            };
          });
        } else if (status === "completed") {
          if (downloadClearTimerRef.current !== null) {
            window.clearTimeout(downloadClearTimerRef.current);
          }
          setTrackDownloadState({
            trackKey: key,
            progress: 100,
            status: "completed",
          });
          downloadClearTimerRef.current = window.setTimeout(() => {
            setTrackDownloadState((prev) =>
              prev?.trackKey === key && prev.status === "completed"
                ? null
                : prev
            );
            downloadClearTimerRef.current = null;
          }, 1400);
        } else if (status === "cancelled" || status === "error") {
          setTrackDownloadState((prev) =>
            prev?.trackKey === key ? null : prev
          );
        }
      }
    )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
      if (downloadClearTimerRef.current !== null) {
        window.clearTimeout(downloadClearTimerRef.current);
        downloadClearTimerRef.current = null;
      }
    };
  }, []);

  const handleCancelDownloadTrack = useCallback(async (trackKey: string) => {
    activeDownloadCancelledRef.current = trackKey;
    if (downloadClearTimerRef.current !== null) {
      window.clearTimeout(downloadClearTimerRef.current);
      downloadClearTimerRef.current = null;
    }
    setTrackDownloadState((prev) => (prev?.trackKey === trackKey ? null : prev));
    try {
      await invoke("cancel_track_extract", { trackKey });
    } catch (err) {
      console.error("Ошибка отмены извлечения дорожки:", err);
    }
  }, []);

  const getExtensionForTrack = useCallback((track: TrackInfo): string => {
    const c = (track.codec || "").toLowerCase();
    if (track.type === "audio") {
      if (c.includes("flac")) return "flac";
      if (c.includes("mp3")) return "mp3";
      if (c.includes("opus")) return "opus";
      if (c.includes("vorbis") || c.includes("ogg")) return "ogg";
      if (c.includes("eac3") || c.includes("ac3")) return "ac3";
      if (c.includes("dts")) return "dts";
      if (c.includes("truehd")) return "thd";
      if (c.includes("wav") || c.includes("pcm")) return "wav";
      if (c.includes("aac")) return "m4a";
      return "m4a";
    } else {
      if (c.includes("ass") || c.includes("ssa")) return "ass";
      if (c.includes("vtt")) return "vtt";
      if (c.includes("pgs")) return "sup";
      return "srt";
    }
  }, []);

  const handleDownloadTrack = useCallback(async (track: TrackInfo) => {
    const curLocale = getEffectiveLocale();
    const d = getDict(curLocale);

    if (!mediaInfo?.path) {
      window.dispatchEvent(
        new CustomEvent("show-osd", { detail: d.osd.noVideoExtract })
      );
      return;
    }

    const currentTracks =
      tracksMediaPathRef.current === mediaInfo.path ? tracksRef.current : tracks;
    const resolvedTrack =
      currentTracks.find((t) => t.type === track.type && t.id === track.id) || track;

    const trackKey = `${resolvedTrack.type}-${resolvedTrack.id}`;
    if (downloadClearTimerRef.current !== null) {
      window.clearTimeout(downloadClearTimerRef.current);
      downloadClearTimerRef.current = null;
    }
    activeDownloadCancelledRef.current = null;

    try {
      const ext = getExtensionForTrack(resolvedTrack);

      // Формируем имя файла из названия дорожки с очисткой от недопустимых символов Windows
      let cleanTrackName = (resolvedTrack.title || "")
        .trim()
        .replace(/[\x00-\x1f\\/:*?"<>|]/g, "_")
        .trim();
      if (!cleanTrackName) {
        const typeLabel = curLocale === "en"
          ? (resolvedTrack.type === "audio" ? "Audio" : "Subtitles")
          : (resolvedTrack.type === "audio" ? "Аудио" : "Субтитры");
        cleanTrackName = resolvedTrack.lang
          ? `${typeLabel}_${resolvedTrack.lang.toUpperCase()}`
          : `${typeLabel}_${resolvedTrack.id}`;
      }

      // Итоговое имя файла совпадает с названием дорожки
      const defaultFileName = `${cleanTrackName}.${ext}`;

      // Базовый путь директории с видео (только для локальных файлов)
      const videoFullPath = mediaInfo.path;
      const isRemote =
        videoFullPath.startsWith("http://") || videoFullPath.startsWith("https://");
      const normalizedPath = videoFullPath.replace(/\\/g, "/");
      const lastSlashIdx = normalizedPath.lastIndexOf("/");
      const videoDir =
        !isRemote && lastSlashIdx !== -1
          ? normalizedPath.substring(0, lastSlashIdx)
          : "";

      // Читаем настройку: сохранять в папку с видео или вызывать диалог
      const saveToVideoDir =
        localStorage.getItem("l-mpv-save-tracks-to-video-dir") !== "false";

      let finalTargetPath: string | null = null;

      if (saveToVideoDir && videoDir) {
        finalTargetPath = `${videoDir}/${defaultFileName}`;
      } else {
        const dialogTitle = curLocale === "en"
          ? `Save ${resolvedTrack.type === "audio" ? "audio track" : "subtitles"}`
          : `Сохранить ${resolvedTrack.type === "audio" ? "аудиодорожку" : "субтитры"}`;
        const filterName = curLocale === "en"
          ? (resolvedTrack.type === "audio" ? "Audio file" : "Subtitles")
          : (resolvedTrack.type === "audio" ? "Аудиофайл" : "Субтитры");

        finalTargetPath = await save({
          title: dialogTitle,
          defaultPath: videoDir ? `${videoDir}/${defaultFileName}` : defaultFileName,
          filters: [
            {
              name: filterName,
              extensions: [ext],
            },
          ],
        });
      }

      if (!finalTargetPath) {
        // Пользователь отменил диалог проводника
        setTrackDownloadState(null);
        return;
      }

      setTrackDownloadState({ trackKey, progress: 0, status: "running" });

      const typeTracks = currentTracks.filter(
        (t) => t.type === resolvedTrack.type && !t.external
      );
      const trackIdx = typeTracks.findIndex((t) => t.id === resolvedTrack.id);
      const streamIndex = trackIdx >= 0 ? trackIdx : Math.max(0, resolvedTrack.id - 1);

      await invoke<string>("extract_track", {
        videoPath: videoFullPath,
        trackType: resolvedTrack.type,
        trackIndex: streamIndex,
        ffIndex: resolvedTrack.ff_index !== undefined ? resolvedTrack.ff_index : null,
        externalFilename: resolvedTrack.external_filename || null,
        targetPath: finalTargetPath,
        trackKey,
        durationSec:
          Number.isFinite(mediaInfo.duration) && mediaInfo.duration > 0
            ? mediaInfo.duration
            : null,
      });

      setTrackDownloadState({ trackKey, progress: 100, status: "completed" });
      if (downloadClearTimerRef.current !== null) {
        window.clearTimeout(downloadClearTimerRef.current);
      }
      downloadClearTimerRef.current = window.setTimeout(() => {
        setTrackDownloadState((prev) =>
          prev?.trackKey === trackKey && prev.status === "completed" ? null : prev
        );
        downloadClearTimerRef.current = null;
      }, 1400);

      const successLabel = curLocale === "en"
        ? (resolvedTrack.type === "audio" ? "Audio track saved" : "Subtitles saved")
        : (resolvedTrack.type === "audio" ? "Аудиодорожка сохранена" : "Субтитры сохранены");
      window.dispatchEvent(
        new CustomEvent("show-osd", {
          detail: `${successLabel}: ${cleanTrackName}.${ext}`,
        })
      );
    } catch (err) {
      const wasCancelled =
        activeDownloadCancelledRef.current === trackKey ||
        String(err).toLowerCase().includes("отменен");
      setTrackDownloadState((prev) => (prev?.trackKey === trackKey ? null : prev));
      if (!wasCancelled) {
        console.error("Ошибка при извлечении дорожки:", err);
        window.dispatchEvent(
          new CustomEvent("show-osd", { detail: d.osd.subsExtractErr })
        );
      }
    }
  }, [mediaInfo?.path, mediaInfo?.duration, getExtensionForTrack, tracks]);

  const contextValue = useMemo<PlayerStateContextType>(() => ({
    mediaInfo,
    hasMedia,
    isIdle,
    chapters,
    isPlaylistOpen,
    setIsPlaylistOpen,
    seeking,
    seekTarget,
    seekTo,
    seekBy,
    togglePause,
    setPause,
    setVolume,
    tracks,
    loadTracks,
    selectAudioTrack,
    selectSubTrack,
    disableSubtitles,
    cycleAudioTrack,
    cycleSubTrack,
    isFullscreen,
    toggleFullscreen,
    downloadingTrackKey,
    trackDownloadState,
    isAudioDownloading,
    isSubDownloading,
    handleDownloadTrack,
    handleCancelDownloadTrack,
    playlist,
    refreshPlaylist,
    setPlaylist,
    prolongControlsIfActive,
  }), [
    mediaInfo,
    hasMedia,
    isIdle,
    chapters,
    isPlaylistOpen,
    seeking,
    seekTarget,
    seekTo,
    seekBy,
    togglePause,
    setPause,
    setVolume,
    tracks,
    loadTracks,
    selectAudioTrack,
    selectSubTrack,
    disableSubtitles,
    cycleAudioTrack,
    cycleSubTrack,
    isFullscreen,
    toggleFullscreen,
    downloadingTrackKey,
    trackDownloadState,
    isAudioDownloading,
    isSubDownloading,
    handleDownloadTrack,
    handleCancelDownloadTrack,
    playlist,
    refreshPlaylist,
    setPlaylist,
    prolongControlsIfActive,
  ]);

  return (
    <LiveStateContext.Provider value={liveState}>
      <PlayerProgressContext.Provider value={progress}>
        <PlayerStateContext.Provider value={contextValue}>
          {children}
        </PlayerStateContext.Provider>
      </PlayerProgressContext.Provider>
    </LiveStateContext.Provider>
  );
}

export function usePlayerState() {
  return useContext(PlayerStateContext);
}
