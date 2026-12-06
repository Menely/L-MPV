/**
 * UI text string formatting and processing utilities.
 */

/**
 * Smart middle truncation of a long title.
 * Preserves the beginning (title/language) and the end (dub/file extension),
 * joining them with a typographic ellipsis "...".
 *
 * @param text Source text string to truncate.
 * @param maxLength Maximum allowed length of the resulting string.
 * @returns Middle-truncated string, or original if within limit.
 */
export function truncateMiddle(text: string, maxLength = 32): string {
  if (!text || text.length <= maxLength) {
    return text;
  }

  const keepStart = Math.ceil((maxLength - 1) * 0.55);
  const keepEnd = Math.floor((maxLength - 1) * 0.45);
  const endSlice = keepEnd > 0 ? text.slice(-keepEnd) : "";

  return `${text.slice(0, keepStart)}…${endSlice}`;
}

