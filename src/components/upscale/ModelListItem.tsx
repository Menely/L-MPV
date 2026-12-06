import React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { getActiveUiScale } from "../../theme/tokens";
import { toLocalDragTransform } from "../../utils/dndCoordinates";
import { GripVertical, Star } from "lucide-react";
import { ModelFileItem, UpscaleCompileProgress } from "./types";
import { ModelTensorRtAction } from "./ModelTensorRtAction";
import { useTranslation } from "../../i18n/LanguageContext";

export interface ModelListItemProps {
  /** Model file data */
  model: ModelFileItem;
  /** Ordinal index in the list (0-indexed) */
  idx: number;
  /** Whether model is selected (kept for prop backward compatibility) */
  isSelected?: boolean;
  /** Whether model is starred as favorite (default) */
  isFavorite: boolean;
  /** Toggle favorite star on the model */
  onToggleFavorite: () => void;
  /** Whether to hide detailed model names */
  hideModelNames: boolean;
  /** Current hotkey bindings */
  customHotkeys?: Record<string, string[]>;
  /** Action ID currently recording a key */
  recordingActionId?: string | null;
  /** Whether GPU supports NVIDIA TensorRT acceleration */
  supportsTensorrt: boolean;
  /** Name of the model currently compiling */
  compilingModel: string | null;
  /** Compilation progress for this model */
  compileProgressItem?: UpscaleCompileProgress;
  /** Selection handler (kept for backward compatibility) */
  onSelect?: () => void;
  /** Trigger 1080p precompilation */
  onPrecompile: () => void;
  /** Toggle hotkey recording mode */
  onStartRecordKey?: () => void;
  /** Record keyboard shortcut */
  onKeyRecord?: (e: React.KeyboardEvent) => void;
  /** Record mouse button */
  onMouseRecord?: (e: React.MouseEvent) => void;
}

/**
 * Card for an individual neural upscaling model in the list:
 * - Supports smooth drag-and-drop reordering via the Grip handle.
 * - Compact grouped icons on the left (grip, index, star) with neat spacing.
 * - Single-line title display without duplication.
 * - Card is static (card click is disabled to avoid misleading the user with fake selection).
 * - Right action block has a strictly fixed 136px width so buttons never shift.
 */
export const ModelListItem: React.FC<ModelListItemProps> = React.memo(({
  model,
  idx,
  isFavorite,
  onToggleFavorite,
  hideModelNames,
  supportsTensorrt,
  compilingModel,
  compileProgressItem,
  onPrecompile,
}) => {
  const { dict } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: model.filename, disabled: !!compilingModel });

  const cardStyle: React.CSSProperties = {
    transform: CSS.Translate.toString(toLocalDragTransform(transform, getActiveUiScale())),
    transition,
    zIndex: isDragging ? 999 : undefined,
    padding: "9px 12px",
    minHeight: 46,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    position: "relative",
    cursor: "default",
  };

  return (
    // Measure a stationary slot; only the card inside it is translated.
    <div ref={setNodeRef} style={{ flex: "0 0 auto", minWidth: 0, position: "relative", zIndex: isDragging ? 999 : undefined }}>
    <div
      style={cardStyle}
      className="glass-tile"
      >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
        {/* Compact control icons block (drag grip, index, star) */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {/* Drag grip handle */}
          <div
            {...attributes}
            {...listeners}
            onClick={(e) => e.stopPropagation()}
            className="hover-bright"
            style={{
              cursor: isDragging ? "grabbing" : "grab",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-muted)",
              opacity: 0.6,
              padding: "2px 0",
              touchAction: "none",
              flexShrink: 0,
              borderRadius: "var(--radius-xs, 4px)",
              transition: "opacity 0.15s ease, color 0.15s ease",
            }}
            title={dict.settings.upscaling.dragReorderTip}
            >
            <GripVertical size={16} />
          </div>

          {/* Model ordinal number (unified neutral style for all cards) */}
          <div
            style={{
              width: 22,
              minWidth: 22,
              height: 22,
              borderRadius: "50%",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              textAlign: "center",
              fontSize: "var(--fs-xs)",
              fontWeight: 600,
              color: "var(--text-secondary)",
              background: "rgba(255, 255, 255, 0.06)",
              border: "1px solid rgba(255, 255, 255, 0.08)",
              flexShrink: 0,
              lineHeight: 1,
              fontVariantNumeric: "tabular-nums",
            }}
            title={dict.settings.upscaling.modelNumberTip(idx + 1)}
            >
            {idx + 1}
          </div>

          {/* Favorite model star: outline by default, gold when selected */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite();
            }}
            className="hover-bright"
            title={isFavorite ? dict.settings.upscaling.favoriteUnsetTitle : dict.settings.upscaling.favoriteSetTitle}
            aria-pressed={isFavorite}
            aria-label={isFavorite ? dict.settings.upscaling.favoriteUnsetTitle : dict.settings.upscaling.favoriteSetTitle}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 2,
              margin: 0,
              background: "transparent",
              border: "none",
              borderRadius: "var(--radius-xs, 4px)",
              cursor: "pointer",
              flexShrink: 0,
              color: isFavorite ? "var(--warning-text)" : "var(--text-muted)",
              opacity: isFavorite ? 1 : 0.6,
              transition: "opacity 0.15s ease, color 0.15s ease",
            }}
            >
            <Star
              size={16}
              fill={isFavorite ? "currentColor" : "none"}
              strokeWidth={isFavorite ? 0 : 1.8}
            />
          </button>
        </div>

        {/* Model name (single line, without gray filename duplication) */}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: "var(--fs-base)",
              fontWeight: 500,
              color: hideModelNames ? "var(--text-muted)" : "var(--text-primary)",
              letterSpacing: hideModelNames ? "0.15em" : "normal",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              userSelect: hideModelNames ? "none" : "auto",
            }}
            >
            {hideModelNames ? "••••••••••••••••" : model.display_name}
          </div>
        </div>
      </div>

      {/* Unified actions block: stable fixed 148px width across all states */}
      <div
        style={{
          width: 148,
          minWidth: 148,
          maxWidth: 148,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          flexShrink: 0,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <ModelTensorRtAction
          model={model}
          supportsTensorrt={supportsTensorrt}
          compilingModel={compilingModel}
          compileProgressItem={compileProgressItem}
          onPrecompile={onPrecompile}
        />
      </div>
    </div>
    </div>
  );
});

ModelListItem.displayName = "ModelListItem";
