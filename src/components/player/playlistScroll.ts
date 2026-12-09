/**
 * Computes the centered scroll offset when the active playlist item lies
 * outside the visible scroll viewport, clamping safely to [0, maxScrollTop].
 * Returns `null` when the item is already comfortably inside the viewport.
 */
export function computePlaylistRevealScrollTop(params: {
  itemTop: number;
  rowHeight: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): number | null {
  const { itemTop, rowHeight, scrollTop, clientHeight, scrollHeight } = params;
  if (clientHeight <= 0 || itemTop < 0) return null;

  const itemBottom = itemTop + rowHeight;
  const visibleBottom = scrollTop + clientHeight;
  if (itemTop >= scrollTop && itemBottom <= visibleBottom) {
    return null;
  }

  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const centered = itemTop - clientHeight / 2 + rowHeight / 2;
  return Math.max(0, Math.min(maxScrollTop, centered));
}
