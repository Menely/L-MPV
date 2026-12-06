/**
 * All supported button identifiers for the right utility block of the control bar.
 */
export const ALL_UTILITY_BUTTON_IDS = [
  "speed",
  "skipOpening",
  "alwaysOnTop",
  "info",
  "mediaInfo",
  "visualizer",
  "playlist",
  "screenshot",
  "fullscreen",
] as const;

export type UtilityButtonId = (typeof ALL_UTILITY_BUTTON_IDS)[number];

/**
 * Default layout of the right utility block across cards (islands):
 * Card 1 — main utilities, Card 2 — fullscreen toggle button.
 */
export const DEFAULT_UTILITY_CARDS: UtilityButtonId[][] = [
  [
    "speed",
    "skipOpening",
    "alwaysOnTop",
    "info",
    "mediaInfo",
    "visualizer",
    "playlist",
    "screenshot",
  ],
  ["fullscreen"],
];

export const UTILITY_CARDS_STORAGE_KEY = "l-mpv-utility-button-cards";
export const UTILITY_CARDS_CHANGED_EVENT = "l-mpv-utility-cards-changed";

const VALID_ID_SET = new Set<string>(ALL_UTILITY_BUTTON_IDS);
const MAX_CARDS_COUNT = ALL_UTILITY_BUTTON_IDS.length;

/**
 * Checks whether the string is a valid utility button identifier.
 */
export function isUtilityButtonId(value: unknown): value is UtilityButtonId {
  return typeof value === "string" && VALID_ID_SET.has(value);
}

/**
 * Creates a deep copy of the default card layout.
 */
export function cloneDefaultUtilityCards(): UtilityButtonId[][] {
  return DEFAULT_UTILITY_CARDS.map((card) => [...card]);
}

/**
 * Normalizes a user card layout:
 * - removes unknown IDs and duplicates;
 * - appends missing buttons so no button is lost;
 * - removes empty cards by default (or preserves them in builder mode).
 */
export function normalizeUtilityCards(
  raw: unknown,
  allowEmptyCards = false,
): UtilityButtonId[][] {
  if (!Array.isArray(raw)) {
    return cloneDefaultUtilityCards();
  }

  const seen = new Set<UtilityButtonId>();
  const cards: UtilityButtonId[][] = [];

  for (const item of raw) {
    if (!Array.isArray(item)) continue;
    const card: UtilityButtonId[] = [];
    for (const id of item) {
      if (isUtilityButtonId(id) && !seen.has(id)) {
        seen.add(id);
        card.push(id);
      }
    }
    if (card.length > 0 || (allowEmptyCards && cards.length < MAX_CARDS_COUNT)) {
      cards.push(card);
    }
  }

  const missing = ALL_UTILITY_BUTTON_IDS.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    if (cards.length === 0) {
      return cloneDefaultUtilityCards();
    }
    const targetCardIndex = cards.findIndex((card) => card.length > 0);
    const index = targetCardIndex >= 0 ? targetCardIndex : 0;
    cards[index] = [...cards[index], ...missing];
  }

  if (!allowEmptyCards) {
    const nonEmpty = cards.filter((card) => card.length > 0);
    return nonEmpty.length > 0 ? nonEmpty : cloneDefaultUtilityCards();
  }

  return cards.length > 0 ? cards.slice(0, MAX_CARDS_COUNT) : cloneDefaultUtilityCards();
}

/**
 * Reads the saved utility card layout from localStorage.
 */
export function getSavedUtilityCards(allowEmptyCards = false): UtilityButtonId[][] {
  try {
    const raw = localStorage.getItem(UTILITY_CARDS_STORAGE_KEY);
    if (!raw) {
      return cloneDefaultUtilityCards();
    }
    return normalizeUtilityCards(JSON.parse(raw), allowEmptyCards);
  } catch (error) {
    console.error("[ControlBarUtilityLayout] Ошибка чтения раскладки карточек:", error);
    return cloneDefaultUtilityCards();
  }
}

/**
 * Saves the utility card layout to localStorage and notifies the UI.
 */
export function saveUtilityCards(
  cards: unknown,
  options: { allowEmptyCards?: boolean; notify?: boolean } = {},
): UtilityButtonId[][] {
  const { allowEmptyCards = false, notify = true } = options;
  const normalized = normalizeUtilityCards(cards, allowEmptyCards);
  try {
    localStorage.setItem(UTILITY_CARDS_STORAGE_KEY, JSON.stringify(normalized));
  } catch (error) {
    console.error("[ControlBarUtilityLayout] Ошибка сохранения раскладки карточек:", error);
  }
  if (notify) {
    window.dispatchEvent(new Event(UTILITY_CARDS_CHANGED_EVENT));
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
  }
  return normalized;
}

/**
 * Resets the utility card layout to factory defaults.
 */
export function resetUtilityCards(): UtilityButtonId[][] {
  return saveUtilityCards(cloneDefaultUtilityCards());
}

/**
 * Checks whether the current card layout matches the default.
 */
export function isDefaultUtilityCards(cards: UtilityButtonId[][]): boolean {
  if (cards.length !== DEFAULT_UTILITY_CARDS.length) {
    return false;
  }
  for (let i = 0; i < DEFAULT_UTILITY_CARDS.length; i++) {
    const current = cards[i];
    const def = DEFAULT_UTILITY_CARDS[i];
    if (!current || current.length !== def.length) {
      return false;
    }
    for (let j = 0; j < def.length; j++) {
      if (current[j] !== def[j]) {
        return false;
      }
    }
  }
  return true;
}
