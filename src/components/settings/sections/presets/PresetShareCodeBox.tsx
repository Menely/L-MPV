import React from "react";
import {
  Check,
  ClipboardPaste,
  Copy,
  KeyRound,
  Play,
  Plus,
} from "lucide-react";
import { useTranslation } from "../../../../i18n/LanguageContext";
import { SettingsIcon } from "../../components/SettingsIcon";

interface PresetShareCodeBoxProps {
  codeInput: string;
  isCurrentCopied: boolean;
  onCodeInputChange: (value: string) => void;
  onCopyCurrentCode: () => void;
  onPasteClipboard: () => void;
  onApplyCode: (e?: React.FormEvent) => void;
  onSaveCode: () => void;
}

export const PresetShareCodeBox: React.FC<PresetShareCodeBoxProps> = React.memo(
  function PresetShareCodeBox({
    codeInput,
    isCurrentCopied,
    onCodeInputChange,
    onCopyCurrentCode,
    onPasteClipboard,
    onApplyCode,
    onSaveCode,
  }) {
    const { dict } = useTranslation();
    const hasCode = codeInput.trim().length > 0;

    return (
      <div className="presets-creator presets-share-card">
        <div className="presets-creator__header">
          <div className="presets-creator__title">
            <SettingsIcon section>
              <KeyRound size={18} color="var(--accent-text, var(--accent))" />
            </SettingsIcon>
            <span>{dict.settings.presets.shareCodeTitle}</span>
          </div>

          <div className="presets-creator__header-actions">
            <button
              type="button"
              className={`presets-btn-text ${isCurrentCopied ? "presets-btn-text--copied" : ""}`}
              onClick={onCopyCurrentCode}
              title={dict.settings.presets.copyCurrentCodeTitle}
            >
              {isCurrentCopied ? <Check size={14} /> : <Copy size={14} />}
              <span>{dict.settings.presets.btnCopyCurrentCode}</span>
            </button>

            <button
              type="button"
              className="presets-btn-text"
              onClick={onPasteClipboard}
              title={dict.settings.presets.pasteCodeTitle}
            >
              <ClipboardPaste size={14} />
              <span>{dict.settings.presets.btnPasteCode}</span>
            </button>
          </div>
        </div>

        <div className="presets-creator__subtitle">
          {dict.settings.presets.shareCodeDesc}
        </div>

        <form onSubmit={onApplyCode} className="presets-creator__form">
          <input
            type="text"
            aria-label={dict.settings.presets.shareCodePlaceholder}
            className="presets-creator__input presets-share-card__input"
            placeholder={dict.settings.presets.shareCodePlaceholder}
            value={codeInput}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => onCodeInputChange(e.target.value)}
          />
          <button
            type="submit"
            className="presets-creator__btn-save"
            disabled={!hasCode}
            title={dict.settings.presets.applyCodeTitle}
          >
            <Play size={14} />
            <span>{dict.settings.presets.btnApplyCode}</span>
          </button>
          <button
            type="button"
            className="presets-share-card__btn-secondary"
            disabled={!hasCode}
            onClick={onSaveCode}
            title={dict.settings.presets.saveCodeTitle}
          >
            <Plus size={15} />
            <span>{dict.settings.presets.btnSaveCode}</span>
          </button>
        </form>
      </div>
    );
  },
);
