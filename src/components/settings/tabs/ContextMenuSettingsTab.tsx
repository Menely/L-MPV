import { createPortal } from "react-dom";
import { getActiveUiScale } from "../../../theme/tokens";
import { ContextMenuDragPreview } from "../components/ContextMenuDragPreview";
import { SettingsIcon } from "../components/SettingsIcon";
import { useTranslation } from "../../../i18n/LanguageContext";
import { memo, useState, useCallback, useMemo, useEffect, useRef } from "react";
import {
  DndContext,
  closestCenter,
  MeasuringStrategy,
  type CollisionDetection,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  UniqueIdentifier,
  getClientRect,
  useDndContext,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  Plus,
  RotateCcw,
  MousePointerClick,
  ChevronRight,
  Check,
  SlidersHorizontal,
  FolderOpen,
} from "lucide-react";
import {
  type LayoutEntry,
  getSavedLayout,
  saveLayout,
  resetLayout,
  LAYOUT_CHANGED_EVENT,
} from "../../../utils/contextMenuLayout";
import {
  MENU_ITEM_REGISTRY,
  MENU_ITEM_MAP,
  type MenuItemDescriptor,
  getLocalizedMenuItem,
} from "../../../utils/contextMenuRegistry";
import {
  SortableCard,
  MENU_ICON_MAP,
} from "../components/ContextMenuEntryCard";

let uniqueKeyCounter = 0;

/** Generates a stable unique key for a layout entry. */
function generateStableKey(entry: LayoutEntry): string {
  if (entry.type === "item") {
    return `item-${entry.id}`;
  }
  uniqueKeyCounter += 1;
  return `divider-${Date.now()}-${uniqueKeyCounter}`;
}

interface KeyedEntry {
  key: string;
  entry: LayoutEntry;
}

function attachKeys(layout: LayoutEntry[]): KeyedEntry[] {
  return layout.map((entry) => ({
    key: generateStableKey(entry),
    entry,
  }));
}

/**
 * Helper component synchronizing scroll with @dnd-kit.
 * Attaches scroll listener ONLY during active dragging (isDragging).
 * Calls measureDroppableContainers([]) on every scroll frame (via requestAnimationFrame)
 * so dnd-kit internal caches update immediately during auto-scroll.
 */
function ScrollSync({
  containerRef,
  isDragging,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  isDragging: boolean;
}) {
  const { measureDroppableContainers } = useDndContext();

  useEffect(() => {
    if (!isDragging) return;
    const el = containerRef.current;
    if (!el) return;
    const outer = el.closest(".settings-side-panel__scroll, .modal__body");
    const scrollContainers = outer && outer !== el ? [el, outer] : [el];

    let rafId: number | null = null;
    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measureDroppableContainers([]);
      });
    };

    scrollContainers.forEach((container) => {
      container.addEventListener("scroll", handleScroll, { passive: true });
    });
    return () => {
      scrollContainers.forEach((container) => {
        container.removeEventListener("scroll", handleScroll);
      });
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [containerRef, isDragging, measureDroppableContainers]);

  return null;
}

// ─── Main Configurator Component ──────────────────────────────────────────────

export const ContextMenuSettingsTab = memo(function ContextMenuSettingsTab() {
  const { dict } = useTranslation();
  const [entries, setEntries] = useState<KeyedEntry[]>(() =>
    attachKeys(getSavedLayout()),
  );
  const [saved, setSaved] = useState(true);
  const [activeId, setActiveId] = useState<UniqueIdentifier | null>(null);
  const dragScaleRef = useRef(1);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isSelfUpdateRef = useRef(false);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const commitEntries = useCallback((next: KeyedEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
    isSelfUpdateRef.current = true;
    saveLayout(next.map((entry) => entry.entry));
    setSaved(true);
  }, []);

  // Sync layout when loaded in background from config/context_menu.json
  useEffect(() => {
    const handleLayoutChanged = () => {
      // Ignore events triggered by this tab's own actions
      if (isSelfUpdateRef.current) {
        isSelfUpdateRef.current = false;
        return;
      }
      const currentEntriesJson = JSON.stringify(entriesRef.current.map((e) => e.entry));
      const saved = getSavedLayout();
      if (JSON.stringify(saved) !== currentEntriesJson) {
        setEntries(attachKeys(saved));
      }
    };
    window.addEventListener(LAYOUT_CHANGED_EVENT, handleLayoutChanged);
    return () => {
      window.removeEventListener(LAYOUT_CHANGED_EVENT, handleLayoutChanged);
    };
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 4,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150,
        tolerance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  /**
   * Precision 1D collision detection algorithm for a vertical menu list.
   * Uses stationary dnd-kit slot bounds adjusted for scroll offset.
   * Visual transforms of child cards are excluded from measurements.
   * Prevents desync between the mouse cursor and the item gap
   * even during continuous upward or downward container auto-scrolling.
   */
  const collisionDetectionStrategy: CollisionDetection = useCallback((args) => {
    const { droppableContainers, droppableRects, pointerCoordinates } = args;

    // Keyboard dragging has no pointer coordinates — fall back to closestCenter
    if (!pointerCoordinates) {
      return closestCenter(args);
    }

    const { y: pointerY } = pointerCoordinates;
    let exactMatchId: UniqueIdentifier | null = null;
    let closestContainer: { id: UniqueIdentifier; distance: number } | null = null;

    interface ItemBound {
      id: UniqueIdentifier;
      top: number;
      bottom: number;
      centerY: number;
    }

    const bounds: ItemBound[] = [];

    for (const container of droppableContainers) {
      if (container.disabled) continue;
      // Slots never transform. Read viewport bounds directly, including CSS zoom
      // and nested scrolling, without trying to invert an animated child matrix.
      const node = container.node.current;
      const rect = node ? getClientRect(node) : droppableRects.get(container.id);
      if (!rect) continue;
      const { top, bottom } = rect;
      const centerY = top + rect.height / 2;

      bounds.push({ id: container.id, top, bottom, centerY });

      // Direct vertical hit of cursor inside card
      if (pointerY>= top && pointerY <= bottom) {
        exactMatchId = container.id;
      }

      // If cursor is in an inter-item gap — distance to card center
      const distance = Math.abs(centerY - pointerY);
      if (!closestContainer || distance < closestContainer.distance) {
        closestContainer = { id: container.id, distance };
      }
    }

    // 1. If cursor is strictly inside a card — instant exact hit
    if (exactMatchId) {
      return [{ id: exactMatchId }];
    }

    if (bounds.length> 0) {
      // Sort by actual on-screen vertical coordinate
      bounds.sort((a, b) => a.top - b.top);

      // 2. If cursor is above the top edge of the topmost list item
      // (e.g., user moved cursor to header or top edge for auto-scroll)
      if (pointerY < bounds[0].top) {
        return [{ id: bounds[0].id }];
      }

      // 3. If cursor is below the bottom edge of the last list item
      if (pointerY> bounds[bounds.length - 1].bottom) {
        return [{ id: bounds[bounds.length - 1].id }];
      }
    }

    // 4. If cursor is between items — pick the vertically closest one
    if (closestContainer) {
      return [{ id: closestContainer.id }];
    }

    return closestCenter(args);
  }, []);

  /** Set of already added entry IDs (O(N) lookup). */
  const addedIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of entries) {
      if (item.entry.type === "item") {
        set.add(item.entry.id);
      }
    }
    return set;
  }, [entries]);

  /** List of items available to add (right column). */
  const availableItems = useMemo(
    () => MENU_ITEM_REGISTRY.filter((d) => !addedIds.has(d.id)),
    [addedIds],
  );

  // ── Drag handlers ────────────────────────────────────────────────────────

  const handleDragStart = useCallback((event: DragStartEvent) => {
    dragScaleRef.current = getActiveUiScale();
    setActiveId(event.active.id);
  }, []);

  const handleDragCancel = useCallback(() => {
    setActiveId(null);
  }, []);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const current = entriesRef.current;
    const oldIndex = current.findIndex((entry) => String(entry.key) === String(active.id));
    const newIndex = current.findIndex((entry) => String(entry.key) === String(over.id));
    if (oldIndex>= 0 && newIndex>= 0) {
      commitEntries(arrayMove(current, oldIndex, newIndex));
    }
  }, [commitEntries]);

  // ── Mutations ────────────────────────────────────────────────────────────

  const removeEntry = useCallback((key: string) => {
    commitEntries(entriesRef.current.filter((entry) => entry.key !== key));
  }, [commitEntries]);

  const addDividerBefore = useCallback((key: string) => {
    const current = entriesRef.current;
    const index = current.findIndex((entry) => entry.key === key);
    if (index < 0) return;
    const newEntry: KeyedEntry = {
      key: generateStableKey({ type: "divider" }),
      entry: { type: "divider" },
    };
    const next = [...current];
    next.splice(index, 0, newEntry);
    commitEntries(next);
  }, [commitEntries]);

  const addItem = useCallback((descriptor: MenuItemDescriptor) => {
    const entry: LayoutEntry = { type: "item", id: descriptor.id };
    const newEntry: KeyedEntry = {
      key: generateStableKey(entry),
      entry,
    };
    commitEntries([...entriesRef.current, newEntry]);
  }, [commitEntries]);

  const addDividerAtEnd = useCallback(() => {
    const newEntry: KeyedEntry = {
      key: generateStableKey({ type: "divider" }),
      entry: { type: "divider" },
    };
    commitEntries([...entriesRef.current, newEntry]);
  }, [commitEntries]);

  // ── Save / Reset ─────────────────────────────────────────────────────────

  const handleSave = useCallback(() => {
    isSelfUpdateRef.current = true;
    saveLayout(entries.map((e) => e.entry));
    setSaved(true);
  }, [entries]);

  const handleReset = useCallback(() => {
    isSelfUpdateRef.current = true;
    const layout = resetLayout();
    setEntries(attachKeys(layout));
    setSaved(true);
  }, []);

  // ── Data for DragOverlay ─────────────────────────────────────────────────

  const activeEntry = activeId
    ? entries.find((e) => String(e.key) === String(activeId))
    : null;

  const activeDescriptor =
    activeEntry?.entry.type === "item"
      ? MENU_ITEM_MAP.get(activeEntry.entry.id)
      : undefined;

  const itemKeys = useMemo(() => entries.map((e) => e.key), [entries]);

  return (
    <div className="cmenu-editor">
      {/* ── Header with action buttons ── */}
      <div className="cmenu-editor__header">
        <span className="cmenu-editor__title">
          <SettingsIcon><MousePointerClick size={14} className="t-accent" /></SettingsIcon>
          {dict.settings.contextMenuConfig.cmenuConfigTitle}
        </span>
        <div className="cmenu-editor__actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={handleReset}

            >
            <RotateCcw size={13} strokeWidth={2.55} /> {dict.settings.contextMenuConfig.btnReset}
          </button>
          <button
            type="button"
            className={`btn btn--sm ${saved ? "btn--secondary" : "btn--accent"}`}
            onClick={handleSave}
            title={dict.settings.contextMenuConfig.btnSaveTitle}
            >
            <Check size={13} /> {dict.settings.contextMenuConfig.btnSaved}
          </button>
        </div>
      </div>

      {/* ── Two-column area ── */}
      <div className="cmenu-editor__body">
        {/* Left column — current menu */}
        <div className="cmenu-editor__current">
          <div className="cmenu-editor__col-header">
            <SettingsIcon><SlidersHorizontal size={14} className="t-accent" /></SettingsIcon>
            <span>{dict.settings.contextMenuConfig.colCurrent}</span>
            <span className="cmenu-editor__count">{entries.length}</span>
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={collisionDetectionStrategy}
            measuring={{
              droppable: {
                strategy: MeasuringStrategy.WhileDragging,
              },
            }}
            autoScroll={{
              threshold: {
                x: 0.15,
                y: 0.15,
              },
              acceleration: 10,
              layoutShiftCompensation: false,
            }}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
            >
            <ScrollSync containerRef={scrollContainerRef} isDragging={activeId !== null} />
            <SortableContext
              items={itemKeys}
              strategy={verticalListSortingStrategy}
              >
              <div className="cmenu-editor__list" ref={scrollContainerRef}>
                {entries.length === 0 ? (
                  <div className="cmenu-editor__empty">
                    <span>{dict.settings.contextMenuConfig.emptyCurrent}</span>
                  </div>
                ) : (
                  entries.map((ke) => {
                    const descriptor =
                      ke.entry.type === "item"
                        ? MENU_ITEM_MAP.get(ke.entry.id)
                        : undefined;
                    return (
                      <SortableCard
                        key={ke.key}
                        id={ke.key}
                        entry={ke.entry}
                        descriptor={descriptor}
                        onRemove={removeEntry}
                        onAddDividerBefore={addDividerBefore}
                      />
                    );
                  })
                )}
              </div>
            </SortableContext>

            {createPortal(
              <DragOverlay dropAnimation={null} zIndex={10001}>
                {activeEntry ? (
                  <ContextMenuDragPreview
                    entry={activeEntry.entry}
                    descriptor={activeDescriptor}
                    scale={dragScaleRef.current}
                  />
                ) : null}
              </DragOverlay>, document.body)}
          </DndContext>

          {/* Button to append a divider at the end */}
          <button
            type="button"
            className="cmenu-editor__add-divider-btn"
            onClick={addDividerAtEnd}
            >
            <Plus size={12} /> {dict.settings.contextMenuConfig.btnAddDivider}
          </button>
        </div>

        {/* Right column — available items */}
        <div className="cmenu-editor__available">
          <div className="cmenu-editor__col-header">
            <SettingsIcon><FolderOpen size={14} className="t-accent" /></SettingsIcon>
            <span>{dict.settings.contextMenuConfig.colAvailable}</span>
            <span className="cmenu-editor__count">{availableItems.length}</span>
          </div>
          <div className="cmenu-editor__available-list">
            {availableItems.length === 0 ? (
              <div className="cmenu-editor__empty">
                <Check size={16} className="t-accent" />
                <span>{dict.settings.contextMenuConfig.emptyAvailable}</span>
              </div>
            ) : (
              availableItems.map((descriptor) => {
                const itemInfo = getLocalizedMenuItem(dict, descriptor);
                return (
                  <div key={descriptor.id} className="cmenu-available-item">
                    <span className="cmenu-available-item__icon">
                      {MENU_ICON_MAP[descriptor.iconName]}
                    </span>
                    <div className="cmenu-available-item__info">
                      <span className="cmenu-available-item__label">{itemInfo.label}</span>
                      {descriptor.hasSubmenu && (
                        <ChevronRight size={11} style={{ opacity: 0.5 }} />
                      )}
                    </div>
                    <button
                      type="button"
                      className="cmenu-available-item__add"
                      onClick={() => addItem(descriptor)}
                      title={dict.settings.contextMenuConfig.btnAddItem(itemInfo.label)}
                      >
                      <Plus size={13} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
