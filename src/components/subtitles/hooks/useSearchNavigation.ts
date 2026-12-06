import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { SubtitleLine } from "../subtitleTypes";

interface UseSearchNavigationParams {
  filteredLines: SubtitleLine[];
  lines: SubtitleLine[];
  activeLineIndex: number;
  position: number;
  estimatedRowHeight: number;
  searchQuery: string;
  listContainerRef: RefObject<HTMLDivElement | null>;
  scrollOffsetRef: RefObject<number>;
  expectedScrollTopRef: RefObject<number>;
  setFollowPlayback: Dispatch<SetStateAction<boolean>>;
  setClickedLineIndex: Dispatch<SetStateAction<number | null>>;
  clickedTimerRef: RefObject<ReturnType<typeof setTimeout> | null>;
  seekTo: (time: number) => void;
  /** Timestamp ref of the last manual navigation. */
  lastManualNavTimeRef?: RefObject<number>;
}

interface UseSearchNavigationResult {
  navAnchor: number | null;
  navPos: number;
  jumpToMatch: (dir: 1 | -1) => void;
  handleStepSubtitle: (dir: 1 | -1) => void;
  /** Reset navigation anchor (e.g., on direct row click). */
  resetNavAnchor: (lineIndex?: number) => void;
  /** Updatable ref for the globalKeyDown listener (always fresh). */
  handleStepSubtitleRef: RefObject<(dir: 1 | -1) => void>;
}

/**
 * Search match navigation (Enter) and gentle arrow-key cue stepping.
 *
 * `jumpToMatch` — moves across search results: does not seek video,
 *   only scrolls the list and disables follow mode.
 *
 * `handleStepSubtitle` — steps through adjacent cues (Up/Down from keyboard):
 *   seeks video to the target cue and scrolls gently only when
 *   moving outside the visible bounds, without snapping the list to center.
 */
export function useSearchNavigation({
  filteredLines,
  lines,
  activeLineIndex,
  position,
  estimatedRowHeight,
  searchQuery,
  listContainerRef,
  scrollOffsetRef,
  expectedScrollTopRef,
  setFollowPlayback,
  setClickedLineIndex,
  clickedTimerRef,
  seekTo,
  lastManualNavTimeRef,
}: UseSearchNavigationParams): UseSearchNavigationResult {
  const [navAnchor, setNavAnchor] = useState<number | null>(null);
  const [navPos, setNavPos] = useState(0);
  const navPosRef = useRef(0);
  const lastNavIndexRef = useRef<number | null>(null);

  // Reset anchor when query or row set changes
  useEffect(() => {
    navPosRef.current = 0;
    setNavPos(0);
    setNavAnchor(null);
    lastNavIndexRef.current = null;
  }, [searchQuery, lines]);

  /**
   * Align to navigation anchor after virtualization window change or
   * match switch.
   */
  useEffect(() => {
    if (navAnchor == null) return;
    const container = listContainerRef.current;
    if (!container) return;

    const rafId = requestAnimationFrame(() => {
      const target = container.querySelector(
        `[data-sub-idx="${navAnchor}"]`
      );
      if (target instanceof HTMLElement) {
        const containerRect = container.getBoundingClientRect();
        const elRect = target.getBoundingClientRect();
        const nextScrollTop =
          container.scrollTop +
          (elRect.top - containerRect.top) -
          container.clientHeight / 2 +
          elRect.height / 2;

        expectedScrollTopRef.current = nextScrollTop;
        container.scrollTo({ top: nextScrollTop, behavior: "auto" });
      }
    });

    return () => cancelAnimationFrame(rafId);
    // filteredLines are needed as a trigger after virtualization window updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navAnchor, filteredLines]);

  /**
   * Jump to next/previous search match.
   * Scroll only — do not seek video; disable follow mode so the
   * rAF loop doesn't pull the list back to the active cue.
   */
  const jumpToMatch = useCallback(
    (dir: 1 | -1) => {
      if (filteredLines.length === 0) return;
      let next: number;
      if (navAnchor === null) {
        next = dir > 0 ? 0 : filteredLines.length - 1;
      } else {
        next =
          (navPosRef.current + dir + filteredLines.length) %
          filteredLines.length;
      }
      navPosRef.current = next;
      setNavPos(next);
      const targetLine = filteredLines[next];
      setNavAnchor(targetLine.index);
      lastNavIndexRef.current = targetLine.index;
      setFollowPlayback(false);
      if (lastManualNavTimeRef) {
        lastManualNavTimeRef.current = Date.now();
      }

      const container = listContainerRef.current;
      if (container) {
        const targetScrollTop = Math.max(
          0,
          next * estimatedRowHeight -
            container.clientHeight / 2 +
            estimatedRowHeight / 2
        );
        expectedScrollTopRef.current = targetScrollTop;
        scrollOffsetRef.current = targetScrollTop;
        container.scrollTo({ top: targetScrollTop, behavior: "auto" });
      }
    },
    [
      filteredLines,
      navAnchor,
      estimatedRowHeight,
      listContainerRef,
      scrollOffsetRef,
      expectedScrollTopRef,
      setFollowPlayback,
      lastManualNavTimeRef,
    ]
  );

  /**
   * Step through cues with arrow keys (Up/Down on keyboard).
   * Seeks video to the target cue and scrolls gently only
   * when approaching screen boundaries.
   */
  const handleStepSubtitle = useCallback(
    (dir: 1 | -1) => {
      const targetLines =
        filteredLines.length > 0 ? filteredLines : lines;
      if (targetLines.length === 0) return;

      const container = listContainerRef.current;

      // 1. Determine current anchor cue
      let currentIdx = -1;

      // Priority A: previously selected cue from keyboard navigation
      if (lastNavIndexRef.current !== null) {
        currentIdx = targetLines.findIndex(
          (l) => l.index === lastNavIndexRef.current
        );
      }

      // Priority B: search match anchor
      if (currentIdx === -1 && navAnchor !== null) {
        currentIdx = targetLines.findIndex((l) => l.index === navAnchor);
      }

      // Priority C: active cue from playback
      if (currentIdx === -1 && activeLineIndex >= 0) {
        currentIdx = targetLines.findIndex(
          (l) => l.index === activeLineIndex
        );
      }

      // Check: if row is found, but the user manually scrolled the list
      // away so it is out of the visible area, anchor from a visible cue instead
      if (container && currentIdx !== -1) {
        const lineItem = targetLines[currentIdx];
        const el = container.querySelector<HTMLElement>(
          `[data-sub-idx="${lineItem.index}"]`
        );
        if (el) {
          const cr = container.getBoundingClientRect();
          const er = el.getBoundingClientRect();
          const isVisible = er.bottom > cr.top && er.top < cr.bottom;
          if (!isVisible) {
            currentIdx = -1;
          }
        } else {
          currentIdx = -1;
        }
      }

      // Priority D: if anchor cue is offscreen — find a visible one in the container
      if (currentIdx === -1 && container) {
        const cr = container.getBoundingClientRect();
        const rendered = Array.from(
          container.querySelectorAll<HTMLElement>("[data-sub-idx]")
        );
        const visibleEl = rendered.find((el) => {
          const er = el.getBoundingClientRect();
          return er.bottom > cr.top + 20 && er.top < cr.bottom - 20;
        });
        if (visibleEl) {
          const subIdx = Number(visibleEl.getAttribute("data-sub-idx"));
          currentIdx = targetLines.findIndex((l) => l.index === subIdx);
        }
      }

      // Compute next index: step forward (+1) or backward (-1)
      let nextIdx: number;
      if (currentIdx !== -1) {
        nextIdx = Math.max(
          0,
          Math.min(targetLines.length - 1, currentIdx + dir)
        );
      } else {
        if (dir > 0) {
          const found = targetLines.findIndex((l) => l.start > position + 0.1);
          nextIdx = found !== -1 ? found : 0;
        } else {
          let found = -1;
          for (let i = targetLines.length - 1; i >= 0; i--) {
            if (targetLines[i].start < position - 0.2) {
              found = i;
              break;
            }
          }
          nextIdx = found !== -1 ? found : targetLines.length - 1;
        }
      }

      const target = targetLines[nextIdx];
      if (!target) return;

      lastNavIndexRef.current = target.index;
      if (searchQuery.trim()) {
        setNavAnchor(target.index);
      }
      setClickedLineIndex(target.index);
      if (clickedTimerRef.current) {
        clearTimeout(clickedTimerRef.current);
      }
      clickedTimerRef.current = setTimeout(() => {
        setClickedLineIndex(null);
      }, 1500);

      // Record manual action timestamp so rAF follow mode doesn't yank the list
      if (lastManualNavTimeRef) {
        lastManualNavTimeRef.current = Date.now();
      }

      seekTo(target.start);

      // 2. Gentle scroll without erratic jumps:
      // If target cue is already in the visible area — scroll = 0.
      // If it goes out of bounds — adjust by the exact missing row height.
      if (container) {
        const targetEl = container.querySelector<HTMLElement>(
          `[data-sub-idx="${target.index}"]`
        );
        if (targetEl) {
          const cr = container.getBoundingClientRect();
          const er = targetEl.getBoundingClientRect();

          const PADDING = 28;
          const topDiff = er.top - cr.top;
          const bottomDiff = cr.bottom - er.bottom;

          let targetScrollTop = container.scrollTop;

          if (topDiff < PADDING) {
            // Element is above comfort zone (overflows top edge)
            const delta = PADDING - topDiff;
            targetScrollTop = Math.max(0, container.scrollTop - delta);
          } else if (bottomDiff < PADDING) {
            // Element is below comfort zone (overflows bottom edge)
            const delta = PADDING - bottomDiff;
            const maxScroll = Math.max(
              0,
              container.scrollHeight - container.clientHeight
            );
            targetScrollTop = Math.min(maxScroll, container.scrollTop + delta);
          }

          if (Math.abs(targetScrollTop - container.scrollTop) > 1) {
            expectedScrollTopRef.current = targetScrollTop;
            scrollOffsetRef.current = targetScrollTop;
            container.scrollTop = targetScrollTop;
          }
        } else {
          // If element is not in DOM (rare jump across virtualization)
          const targetPos = targetLines.findIndex(
            (l) => l.index === target!.index
          );
          if (targetPos >= 0) {
            const approxTop = Math.max(
              0,
              targetPos * estimatedRowHeight - container.clientHeight / 2
            );
            expectedScrollTopRef.current = approxTop;
            scrollOffsetRef.current = approxTop;
            container.scrollTop = approxTop;
          }
        }
      }
    },
    [
      filteredLines,
      lines,
      activeLineIndex,
      position,
      navAnchor,
      searchQuery,
      seekTo,
      estimatedRowHeight,
      listContainerRef,
      scrollOffsetRef,
      expectedScrollTopRef,
      setClickedLineIndex,
      clickedTimerRef,
      lastManualNavTimeRef,
    ]
  );

  // Updatable ref for the global keydown listener
  const handleStepSubtitleRef = useRef<(dir: 1 | -1) => void>(
    handleStepSubtitle
  );
  useEffect(() => {
    handleStepSubtitleRef.current = handleStepSubtitle;
  }, [handleStepSubtitle]);

  const resetNavAnchor = useCallback((lineIndex?: number) => {
    setNavAnchor(null);
    if (lineIndex !== undefined) {
      lastNavIndexRef.current = lineIndex;
    }
  }, []);

  return {
    navAnchor,
    navPos,
    jumpToMatch,
    handleStepSubtitle,
    resetNavAnchor,
    handleStepSubtitleRef,
  };
}
