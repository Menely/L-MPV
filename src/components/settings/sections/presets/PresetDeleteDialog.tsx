import React from "react";
import { useTranslation } from "../../../../i18n/LanguageContext";
import type { SettingsPreset } from "../../../../presets";

interface PresetDeleteDialogProps {
  preset: SettingsPreset;
  onCancel: () => void;
  onConfirm: () => void;
}

export const PresetDeleteDialog: React.FC<PresetDeleteDialogProps> = React.memo(
  function PresetDeleteDialog({ preset, onCancel, onConfirm }) {
    const { dict } = useTranslation();

    return (
      <div className="confirm-overlay" onClick={onCancel} role="presentation">
        <div
          data-lg-webview="popup"
          className="confirm-dialog"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-title"
        >
          <h3 className="confirm-dialog__title" id="confirm-delete-title">
            {dict.settings.presets.confirmDeleteTitle}
          </h3>

          <p className="confirm-dialog__message">
            {dict.settings.presets.confirmDelete(preset.name)}
          </p>

          <p className="confirm-dialog__warning">
            {dict.settings.presets.confirmDeleteWarning}
          </p>

          <div className="confirm-dialog__actions">
            <button
              type="button"
              className="confirm-dialog__btn confirm-dialog__btn--cancel"
              onClick={onCancel}
              autoFocus
            >
              {dict.settings.presets.btnDeleteCancel}
            </button>
            <button
              type="button"
              className="confirm-dialog__btn confirm-dialog__btn--confirm confirm-dialog__btn--danger"
              onClick={onConfirm}
            >
              {dict.settings.presets.btnDeleteConfirm}
            </button>
          </div>
        </div>
      </div>
    );
  },
);
