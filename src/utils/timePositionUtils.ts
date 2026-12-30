/**
 * Utilities for managing the playback time display position in L-MPV.
 *
 * Supported positions:
 * - "timeline_right": Right of the timeline (Default layout)
 * - "timeline_left": Left of the timeline
 * - "volume_right": Right of the volume percentage (in the bottom control bar)
 */

import { dispatchSettingsChanged } from "../theme/events";

export type TimeDisplayPosition =
  | "timeline_right"
  | "timeline_left"
  | "volume_right"
  | "toolbar_right"
  | "timeline_floating_center"
  | "titlebar";

export const TIME_POSITION_STORAGE_KEY = "l-mpv-time-position";
export const DEFAULT_TIME_POSITION: TimeDisplayPosition = "timeline_right";

export interface TimePositionOption {
  id: TimeDisplayPosition;
  label: string;
  desc: string;
}

export const TIME_POSITION_OPTIONS: TimePositionOption[] = [
  {
    id: "timeline_left",
    label: "Слева от таймлайна",
    desc: "Перед полосой перемотки",
  },
  {
    id: "timeline_right",
    label: "Справа от таймлайна",
    desc: "Стандартное положение",
  },
  {
    id: "volume_right",
    label: "Справа от громкости",
    desc: "В тулбаре рядом со звуком",
  },
  {
    id: "toolbar_right",
    label: "Справа в тулбаре",
    desc: "Перед кнопками масштаба",
  },
  {
    id: "timeline_floating_center",
    label: "По центру над таймлайном",
    desc: "Парящая капсула",
  },
  {
    id: "titlebar",
    label: "В заголовке окна (Titlebar)",
    desc: "В верхней системной панели",
  },
];

/**
 * Reads the saved playback time position from localStorage with validation.
 */
export function getSavedTimePosition(): TimeDisplayPosition {
  try {
    const saved = localStorage.getItem(TIME_POSITION_STORAGE_KEY) as TimeDisplayPosition;
    const validPositions: TimeDisplayPosition[] = [
      "timeline_left",
      "timeline_right",
      "volume_right",
      "toolbar_right",
      "timeline_floating_center",
      "titlebar",
    ];
    if (saved && validPositions.includes(saved)) {
      return saved;
    }
  } catch (e) {
    console.error("Ошибка чтения позиции времени из localStorage:", e);
  }
  return DEFAULT_TIME_POSITION;
}

/**
 * Saves the selected playback time position to localStorage and dispatches a global sync event.
 */
export function saveTimePosition(pos: TimeDisplayPosition): void {
  try {
    localStorage.setItem(TIME_POSITION_STORAGE_KEY, pos);
  } catch (e) {
    console.error("Ошибка сохранения позиции времени в localStorage:", e);
  }
  dispatchSettingsChanged();
}
