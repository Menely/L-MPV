/**
 * Smart subtitle tokenizer built on the native Intl.Segmenter Web API.
 *
 * Provides locale-aware segmentation of cues into words, punctuation,
 * and tokens. Unlike naive text.split(/\s+/), it properly handles:
 * 1. Space-less logographic scripts (CJK: Japanese, Chinese, Korean).
 * 2. Compound words, hyphens, and apostrophes ("what's-up", "don't", "c'est-a-dire").
 * 3. Reading speed calculation (WPM / CPS) per professional subtitling standards.
 * 4. High-speed LRU caching for instant O(1) access while scrolling.
 */

import type { SubtitleLine } from "./subtitleTypes";

// ─── Type definitions for modern Web API Intl.Segmenter (Chromium 87+) ─────
declare namespace Intl {
  interface SegmentData {
    segment: string;
    index: number;
    input: string;
    isWordLike?: boolean;
  }

  interface Segments {
    [Symbol.iterator](): IterableIterator<SegmentData>;
    containing(index: number): SegmentData | undefined;
  }

  interface SegmenterOptions {
    granularity?: "grapheme" | "word" | "sentence";
    localeMatcher?: "best fit" | "lookup";
  }

  interface Segmenter {
    segment(input: string): Segments;
  }

  interface SegmenterConstructor {
    new (locales?: string | string[], options?: SegmenterOptions): Segmenter;
    (locales?: string | string[], options?: SegmenterOptions): Segmenter;
    supportedLocalesOf(locales: string | string[], options?: SegmenterOptions): string[];
  }

  const Segmenter: SegmenterConstructor | undefined;
}

/** Single subtitle token with metadata */
export interface SubtitleWordToken {
  /** Token text */
  segment: string;
  /** Whether token is a real word (not punctuation or whitespace) */
  isWord: boolean;
  /** Start character index in the source string */
  index: number;
  /** Segment length */
  length: number;
}

/** Speech and reading speed metrics for a subtitle cue */
export interface SubtitleSpeechMetrics {
  /** Number of words in the cue */
  wordCount: number;
  /** Number of characters (excluding spaces) */
  charCount: number;
  /** Reading speed in Words Per Minute */
  wpm: number;
  /** Reading speed in Characters Per Second */
  cps: number;
  /** Whether comfortable reading threshold is exceeded (> 210 WPM or > 21 CPS) */
  isTooFast: boolean;
}

/** Summary statistics for the subtitle corpus */
export interface SubtitleCorpusStats {
  /** Total number of cues */
  totalLines: number;
  /** Total word count */
  totalWords: number;
  /** Number of unique lexemes in the track */
  uniqueWordsCount: number;
  /** Average speech rate in the track (WPM) */
  averageWpm: number;
}

// ─── High-performance Caches ───────────────────────────────────────────────

/** Cache of Intl.Segmenter instances per locale for maximum throughput */
const segmenterCache = new Map<string, Intl.Segmenter>();

/** Cache of word counts to avoid re-segmenting during scroll */
const wordCountCache = new Map<string, number>();
const MAX_WORD_COUNT_CACHE = 2000;

/** Cache of speech rate metrics for O(1) virtualized row rendering */
const speechMetricsCache = new Map<string, SubtitleSpeechMetrics>();
const MAX_SPEECH_METRICS_CACHE = 1500;

/**
 * Clears internal tokenizer caches (called when media file or track changes).
 */
export function clearTokenizerCache(): void {
  wordCountCache.clear();
  speechMetricsCache.clear();
}

/**
 * Normalizes a subtitle track language code (ISO 639-1 / 639-2) into a standard BCP-47 locale.
 *
 * @param langCode Language code from track metadata (e.g., "rus", "eng", "jpn")
 * @param fallbackLocale Default locale when code is missing
 * @returns BCP-47 locale (e.g., "ru-RU", "ja-JP")
 */
export function normalizeSubtitleLocale(
  langCode?: string,
  fallbackLocale: string = "ru-RU"
): string {
  if (!langCode) return fallbackLocale;
  const clean = langCode.trim().toLowerCase();

  if (clean.startsWith("ru") || clean === "rus") return "ru-RU";
  if (clean.startsWith("en") || clean === "eng") return "en-US";
  if (clean.startsWith("ja") || clean === "jpn") return "ja-JP";
  if (clean.startsWith("zh") || clean === "chi" || clean === "zho") return "zh-CN";
  if (clean.startsWith("ko") || clean === "kor") return "ko-KR";
  if (clean.startsWith("fr") || clean === "fra" || clean === "fre") return "fr-FR";
  if (clean.startsWith("de") || clean === "deu" || clean === "ger") return "de-DE";
  if (clean.startsWith("es") || clean === "spa") return "es-ES";
  if (clean.startsWith("it") || clean === "ita") return "it-IT";

  return clean.length === 2 ? `${clean}-${clean.toUpperCase()}` : fallbackLocale;
}

/**
 * Retrieves or initializes a cached Intl.Segmenter instance.
 * Returns null if the API is unsupported for safe fallback.
 */
function getWordSegmenter(locale: string = "ru-RU"): Intl.Segmenter | null {
  if (typeof Intl === "undefined" || !Intl.Segmenter) {
    return null;
  }

  const SegmenterCtor = Intl.Segmenter;
  let segmenter = segmenterCache.get(locale);
  if (!segmenter) {
    try {
      segmenter = new SegmenterCtor(locale, { granularity: "word" });
      segmenterCache.set(locale, segmenter);
    } catch {
      try {
        segmenter = new SegmenterCtor(undefined, { granularity: "word" });
        segmenterCache.set(locale, segmenter);
      } catch {
        return null;
      }
    }
  }
  return segmenter;
}

/**
 * Segments cue text into word and inter-word tokens using Intl.Segmenter.
 *
 * @param text Source subtitle cue text
 * @param locale Text locale (defaults to "ru-RU")
 * @returns Array of SubtitleWordToken items
 */
export function segmentSubtitleWords(
  text: string,
  locale: string = "ru-RU"
): SubtitleWordToken[] {
  if (!text) return [];

  const segmenter = getWordSegmenter(locale);
  if (segmenter) {
    const tokens: SubtitleWordToken[] = [];
    const iterator = segmenter.segment(text);
    for (const item of iterator) {
      tokens.push({
        segment: item.segment,
        isWord: Boolean(item.isWordLike),
        index: item.index,
        length: item.segment.length,
      });
    }
    return tokens;
  }

  // Regex fallback for environments without Intl.Segmenter
  const tokens: SubtitleWordToken[] = [];
  const regex = /([\p{L}\p{N}]+|[^\p{L}\p{N}\s]+|\s+)/gu;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const segment = match[0];
    const isWord = /^[\p{L}\p{N}]+$/u.test(segment);
    tokens.push({
      segment,
      isWord,
      index: match.index,
      length: segment.length,
    });
  }

  return tokens;
}

/**
 * Computes exact locale-aware word count in a subtitle cue
 * (including space-less CJK) with result caching.
 *
 * @param text Subtitle text
 * @param locale Text locale
 * @returns Word count
 */
export function countSubtitleWords(text: string, locale: string = "ru-RU"): number {
  if (!text || !text.trim()) return 0;

  const cacheKey = `${text}__${locale}`;
  const cached = wordCountCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  let count = 0;
  const segmenter = getWordSegmenter(locale);
  if (segmenter) {
    for (const item of segmenter.segment(text)) {
      if (item.isWordLike) {
        count++;
      }
    }
  } else {
    const matches = text.match(/[\p{L}\p{N}]+/gu);
    count = matches ? matches.length : 0;
  }

  // Batch-evict older cache entries to guard against memory leaks
  if (wordCountCache.size >= MAX_WORD_COUNT_CACHE) {
    let evicted = 0;
    for (const key of wordCountCache.keys()) {
      wordCountCache.delete(key);
      evicted++;
      if (evicted >= 400) break;
    }
  }

  wordCountCache.set(cacheKey, count);
  return count;
}

/**
 * Computes professional cue speech-rate metrics (WPM / CPS)
 * from line display duration and word count recognized by Intl.Segmenter.
 * Result is cached for O(1) virtual list scrolling performance.
 *
 * @param text Cue text
 * @param durationSeconds Cue display duration in seconds
 * @param locale Text locale
 * @returns SubtitleSpeechMetrics object
 */
export function computeSpeechMetrics(
  text: string,
  durationSeconds: number,
  locale: string = "ru-RU"
): SubtitleSpeechMetrics {
  if (!text || durationSeconds <= 0) {
    return {
      wordCount: 0,
      charCount: 0,
      wpm: 0,
      cps: 0,
      isTooFast: false,
    };
  }

  // Clamp minimum duration to 0.4s to avoid division by zero on flashes
  const safeDuration = Math.max(durationSeconds, 0.4);
  const cacheKey = `${text}__${safeDuration.toFixed(2)}__${locale}`;

  const cached = speechMetricsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const wordCount = countSubtitleWords(text, locale);
  const cleanChars = text.replace(/\s+/g, "").length;

  const wpm = Math.round((wordCount / safeDuration) * 60);
  const cps = Number((cleanChars / safeDuration).toFixed(1));

  // Subtitling standard thresholds (Netflix / BBC / EBU-TT):
  // Comfortable threshold: up to 210 WPM and up to 21 CPS.
  const isTooFast = wpm > 210 || cps > 21.0;

  const metrics: SubtitleSpeechMetrics = {
    wordCount,
    charCount: cleanChars,
    wpm,
    cps,
    isTooFast,
  };

  if (speechMetricsCache.size >= MAX_SPEECH_METRICS_CACHE) {
    let evicted = 0;
    for (const key of speechMetricsCache.keys()) {
      speechMetricsCache.delete(key);
      evicted++;
      if (evicted >= 300) break;
    }
  }

  speechMetricsCache.set(cacheKey, metrics);
  return metrics;
}

/**
 * Computes overall statistics across the entire subtitle track:
 * total word count, unique word vocabulary, and average reading speed.
 *
 * @param lines List of subtitle lines
 * @param locale Text locale
 * @returns SubtitleCorpusStats summary
 */
export function computeSubtitlesCorpusStats(
  lines: SubtitleLine[],
  locale: string = "ru-RU"
): SubtitleCorpusStats {
  let totalWords = 0;
  let totalDuration = 0;
  const uniqueWords = new Set<string>();

  const segmenter = getWordSegmenter(locale);

  for (const line of lines) {
    const duration = Math.max(line.end - line.start, 0);
    totalDuration += duration;

    if (segmenter) {
      for (const item of segmenter.segment(line.text)) {
        if (item.isWordLike) {
          totalWords++;
          uniqueWords.add(item.segment.toLowerCase());
        }
      }
    } else {
      const words = line.text.match(/[\p{L}\p{N}]+/gu);
      if (words) {
        totalWords += words.length;
        for (const w of words) {
          uniqueWords.add(w.toLowerCase());
        }
      }
    }
  }

  const averageWpm =
    totalDuration > 0 ? Math.round((totalWords / totalDuration) * 60) : 0;

  return {
    totalLines: lines.length,
    totalWords,
    uniqueWordsCount: uniqueWords.size,
    averageWpm,
  };
}

/**
 * Checks whether the query matches whole-word boundaries (Whole Word Match)
 * using native Intl.Segmenter.
 *
 * @param text Source text
 * @param query Search word
 * @param locale Text locale
 * @returns true if the word appears in text as a standalone lexeme
 */
export function isWholeWordMatch(
  text: string,
  query: string,
  locale: string = "ru-RU"
): boolean {
  if (!text || !query) return false;
  const qClean = query.trim().toLowerCase();
  if (!qClean) return false;

  const segmenter = getWordSegmenter(locale);
  if (segmenter) {
    for (const item of segmenter.segment(text)) {
      if (item.isWordLike && item.segment.toLowerCase() === qClean) {
        return true;
      }
    }
    return false;
  }

  const regex = new RegExp(`\\b${qClean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  return regex.test(text);
}
