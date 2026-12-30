import { useEffect } from "react";

interface SavedPlaylistEscapeOptions {
  isPresent: boolean;
  hasEditor: boolean;
  confirmDelete: boolean;
  menu: boolean;
  hasQuery: boolean;
  setEditor: (value: null) => void;
  setConfirmDelete: (value: false) => void;
  setMenu: (value: false) => void;
  setQuery: (value: "") => void;
}

export function useSavedPlaylistEscape({
  isPresent, hasEditor, confirmDelete, menu, hasQuery,
  setEditor, setConfirmDelete, setMenu, setQuery,
}: SavedPlaylistEscapeOptions): void {
  useEffect(() => {
    if (!isPresent || (!hasEditor && !confirmDelete && !menu && !hasQuery)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("[data-navigation-popover]")) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (hasEditor) setEditor(null);
      else if (confirmDelete) setConfirmDelete(false);
      else if (menu) setMenu(false);
      else setQuery("");
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [isPresent, hasEditor, confirmDelete, menu, hasQuery, setEditor, setConfirmDelete, setMenu, setQuery]);
}
