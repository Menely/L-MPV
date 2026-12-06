import { useState, useEffect, useCallback, type RefObject, type KeyboardEvent } from "react";
import type { CategoryKey } from "./mediaInfoTypes";

interface UseMediaInfoSearchNavOptions {
  searchQuery: string;
  activeCategory: CategoryKey;
  matchCount: number;
  bodyRef: RefObject<HTMLDivElement | null>;
  motionAllowed: boolean;
}

/**
 * Hook for navigating search matches in the MediaInfo report:
 * step forward/backward (buttons and Enter / Shift+Enter) and scroll to the active row.
 */
export function useMediaInfoSearchNav({
  searchQuery,
  activeCategory,
  matchCount,
  bodyRef,
  motionAllowed,
}: UseMediaInfoSearchNavOptions) {
  const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);

  // Reset index when search query or category filter changes
  useEffect(() => {
    setActiveMatchIndex(0);
  }, [searchQuery, activeCategory]);

  // Safely clamp index when matches are recalculated (e.g. when report language changes)
  useEffect(() => {
    if (matchCount === 0) {
      setActiveMatchIndex(0);
    } else if (activeMatchIndex >= matchCount) {
      setActiveMatchIndex(matchCount - 1);
    }
  }, [matchCount, activeMatchIndex]);

  const jumpMatch = useCallback(
    (delta: 1 | -1) => {
      if (matchCount <= 0) return;
      setActiveMatchIndex((prev) => (prev + delta + matchCount) % matchCount);
    },
    [matchCount]
  );

  const handleSearchKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter" && matchCount > 0) {
        e.preventDefault();
        jumpMatch(e.shiftKey ? -1 : 1);
      }
    },
    [matchCount, jumpMatch]
  );

  // Highlight and smoothly scroll to the currently active match
  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;

    const prevCurrent = container.querySelectorAll(".mediainfo-row--match-current");
    prevCurrent.forEach((el) => el.classList.remove("mediainfo-row--match-current"));

    if (!searchQuery.trim()) return;

    const matches = container.querySelectorAll<HTMLElement>(
      ".mediainfo-row--match, .mediainfo-floating-window__line--match"
    );
    if (matches.length === 0) return;

    const targetIdx = Math.min(activeMatchIndex, matches.length - 1);
    const target = matches[targetIdx];
    if (target) {
      target.classList.add("mediainfo-row--match-current");
      target.scrollIntoView({
        block: "nearest",
        behavior: motionAllowed ? "smooth" : "auto",
      });
    }
  }, [searchQuery, activeCategory, activeMatchIndex, matchCount, bodyRef, motionAllowed]);

  return {
    activeMatchIndex,
    jumpMatch,
    handleSearchKeyDown,
  };
}
