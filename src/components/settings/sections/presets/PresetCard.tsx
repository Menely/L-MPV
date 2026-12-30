import React from "react";
import {
  Check,
  Copy,
  Download,
  Edit2,
  Play,
  RotateCw,
  Trash2,
} from "lucide-react";
import { getIntlLocale } from "../../../../i18n";
import { useTranslation } from "../../../../i18n/LanguageContext";
import type { SettingsPreset } from "../../../../presets";
import { PresetBadges } from "./PresetBadges";

interface PresetCardProps {
  preset: SettingsPreset;
  isApplied: boolean;
  isEditing: boolean;
  editingName: string;
  isCodeCopied: boolean;
  onEditingNameChange: (value: string) => void;
  onStartRename: (preset: SettingsPreset) => void;
  onSaveRename: (presetId: string) => void;
  onCancelRename: () => void;
  onApply: (preset: SettingsPreset) => void;
  onCopyCode: (preset: SettingsPreset) => void;
  onOverwrite: (preset: SettingsPreset) => void;
  onExportSingle: (preset: SettingsPreset) => void;
  onRequestDelete: (preset: SettingsPreset) => void;
}

export const PresetCard: React.FC<PresetCardProps> = React.memo(function PresetCard({
  preset,
  isApplied,
  isEditing,
  editingName,
  isCodeCopied,
  onEditingNameChange,
  onStartRename,
  onSaveRename,
  onCancelRename,
  onApply,
  onCopyCode,
  onOverwrite,
  onExportSingle,
  onRequestDelete,
}) {
  const { dict, locale } = useTranslation();
  const isBuiltIn = Boolean(preset.isBuiltIn);

  const formatDate = (timestamp: number): string => {
    try {
      const dateLocale = getIntlLocale(locale);
      return new Date(timestamp).toLocaleDateString(dateLocale, {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch {
      return "";
    }
  };

  const localizedBuiltIn = isBuiltIn
    ? dict.settings.presets.builtinPresets[preset.id]
    : undefined;
  const displayName = localizedBuiltIn?.name || preset.name;
  const displayDescription = localizedBuiltIn?.description || preset.description;

  return (
    <div
      className={`preset-card ${isBuiltIn ? "preset-card--builtin" : ""} ${
        isApplied ? "preset-card--active" : ""
      }`}
    >
      <div className="preset-card__top">
        <div className="preset-card__info">
          <div className="preset-card__name-row">
            {isEditing ? (
              <input
                type="text"
                className="preset-card__rename-input"
                value={editingName}
                autoFocus
                onChange={(e) => onEditingNameChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onSaveRename(preset.id);
                  if (e.key === "Escape") onCancelRename();
                }}
                onBlur={() => onSaveRename(preset.id)}
              />
            ) : (
              <span className="preset-card__name" title={displayName}>
                {displayName}
              </span>
            )}
            {isBuiltIn ? (
              <span className="preset-card__badge-builtin">
                {dict.settings.presets.badgeBuiltin}
              </span>
            ) : (
              <span className="preset-card__meta">
                {formatDate(preset.updatedAt || preset.createdAt)}
              </span>
            )}
          </div>

          {isBuiltIn && displayDescription && (
            <span className="preset-card__desc">{displayDescription}</span>
          )}

          <PresetBadges preset={preset} />
        </div>

        <div className="preset-card__actions-col">
          <button
            type="button"
            className={`preset-action-btn ${
              isApplied ? "preset-action-btn--applied" : "preset-action-btn--apply"
            }`}
            onClick={() => onApply(preset)}
            title={
              isBuiltIn
                ? dict.settings.presets.btnApplyBuiltinTitle
                : dict.settings.presets.btnApplyUserTitle
            }
          >
            {isApplied ? (
              <Check size={14} strokeWidth={2.5} className="no-shrink" />
            ) : (
              <Play size={14} className="no-shrink" />
            )}
            <span>
              {isApplied ? dict.settings.presets.btnActive : dict.settings.presets.btnApply}
            </span>
          </button>

          {!isBuiltIn ? (
            <div className="preset-card__actions-row">
              <button
                type="button"
                className={`preset-action-btn preset-action-btn--icon ${
                  isCodeCopied ? "preset-action-btn--copied" : ""
                }`}
                onClick={() => onCopyCode(preset)}
                title={dict.settings.presets.btnCopyCodeTitle}
                aria-label={dict.settings.presets.btnCopyCodeTitle}
              >
                {isCodeCopied ? <Check size={12} /> : <Copy size={12} />}
              </button>

              <button
                type="button"
                className="preset-action-btn preset-action-btn--icon"
                onClick={() => onOverwrite(preset)}
                title={dict.settings.presets.btnUpdateTitle}
                aria-label={dict.settings.presets.btnUpdateTitle}
              >
                <RotateCw size={12} />
              </button>

              <button
                type="button"
                className="preset-action-btn preset-action-btn--icon"
                onClick={() => onStartRename(preset)}
                title={dict.settings.presets.btnRenameTitle}
                aria-label={dict.settings.presets.btnRenameTitle}
              >
                <Edit2 size={12} />
              </button>

              <button
                type="button"
                className="preset-action-btn preset-action-btn--icon"
                onClick={() => onExportSingle(preset)}
                title={dict.settings.presets.btnExportTitle}
                aria-label={dict.settings.presets.btnExportTitle}
              >
                <Download size={12} />
              </button>

              <button
                type="button"
                className="preset-action-btn preset-action-btn--icon preset-action-btn--danger"
                onClick={() => onRequestDelete(preset)}
                title={dict.settings.presets.btnDeleteConfirm}
                aria-label={dict.settings.presets.btnDeleteConfirm}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ) : (
            <div className="preset-card__actions-row preset-card__actions-row--builtin">
              <button
                type="button"
                className={`preset-action-btn preset-action-btn--icon ${
                  isCodeCopied ? "preset-action-btn--copied" : ""
                }`}
                onClick={() => onCopyCode(preset)}
                title={dict.settings.presets.btnCopyCodeTitle}
                aria-label={dict.settings.presets.btnCopyCodeTitle}
              >
                {isCodeCopied ? <Check size={13} /> : <Copy size={13} />}
              </button>

              <button
                type="button"
                className="preset-action-btn preset-action-btn--icon"
                onClick={() => onExportSingle(preset)}
                title={dict.settings.presets.btnExportTitle}
                aria-label={dict.settings.presets.btnExportTitle}
              >
                <Download size={13} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
