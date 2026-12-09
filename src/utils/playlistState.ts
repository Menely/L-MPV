export interface PlaylistItemShape {
  index: number;
  filename: string;
  title: string;
  current: boolean;
}

/**
 * Checks whether two playlist snapshots are semantically identical so redundant
 * backend refresh events do not trigger extra UI renders or row flashes.
 */
export function arePlaylistsEqual<T extends PlaylistItemShape>(
  prev: readonly T[],
  next: readonly T[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.index !== b.index ||
      a.filename !== b.filename ||
      a.title !== b.title ||
      a.current !== b.current
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Optimistically moves the `current` marker to `activePath` when that file is
 * already present in the current playlist, keeping existing items visible
 * while `get_playlist` confirms the backend state.
 */
export function updatePlaylistCurrentForPath<T extends PlaylistItemShape>(
  items: readonly T[],
  activePath: string,
): T[] {
  if (!activePath || items.length === 0) return items as T[];
  const hasMatch = items.some((item) => item.filename === activePath);
  if (!hasMatch) return items as T[];

  let changed = false;
  const updated = items.map((item) => {
    const nextCurrent = item.filename === activePath;
    if (item.current !== nextCurrent) {
      changed = true;
      return { ...item, current: nextCurrent };
    }
    return item;
  });
  return changed ? updated : (items as T[]);
}

export function buildPlaylistFilesSignature(
  items: readonly Pick<PlaylistItemShape, "filename">[],
): string {
  return items.map((item) => item.filename).join("\n");
}
