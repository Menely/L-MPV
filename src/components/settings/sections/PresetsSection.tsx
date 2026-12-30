import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  FolderOpen,
  Layers,
  Palette,
  Plus,
  RotateCw,
  Sparkles,
  Upload,
} from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import {
  BUILT_IN_PRESETS,
  PresetShareCodeError,
  applySettingsPreset,
  captureCurrentSettings,
  copyPresetShareCode,
  decodePresetShareCode,
  exportAllPresetsToFile,
  exportPresetToFile,
  getSavedActivePresetId,
  importPresetsFromNativeDialog,
  isSettingsMatchingPreset,
  loadUserPresets,
  openPresetsFolder,
  saveActivePresetId,
  saveUserPresets,
  type SettingsPreset,
} from "../../../utils/presetsUtils";
import { EmptyState } from "../components/SettingBlocks";
import { SettingsIcon } from "../components/SettingsIcon";
import {
  getPreloadedUserPresets,
  loadPreloadedUserPresets,
  storeUserPresets,
} from "../lib/settingsTabPreload";
import {
  getSettingsViewSession,
  updateSettingsViewSession,
} from "../lib/settingsViewSession";
import { PresetCard } from "./presets/PresetCard";
import { PresetDeleteDialog } from "./presets/PresetDeleteDialog";
import { PresetShareCodeBox } from "./presets/PresetShareCodeBox";

const PRESETS_USER_OPEN_KEY = "l-mpv-presets-user-open";
const PRESETS_BUILTIN_OPEN_KEY = "l-mpv-presets-builtin-open";

function readGroupOpen(key: string, def: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? def : v === "true";
  } catch {
    return def;
  }
}

function writeGroupOpen(key: string, val: boolean): void {
  try {
    localStorage.setItem(key, val ? "true" : "false");
  } catch {
    /* ignore — portability is unaffected, simply won't be remembered */
  }
}

function makeUniquePresetName(baseName: string, existing: readonly SettingsPreset[]): string {
  const trimmed = baseName.trim() || "Shared Preset";
  const taken = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  let index = 2;
  while (taken.has(`${trimmed} (${index})`.toLowerCase())) {
    index += 1;
  }
  return `${trimmed} (${index})`;
}

interface PresetsSectionProps {
  /** Optional callback on preset apply for external handlers */
  onPresetApplied?: (preset: SettingsPreset) => void;
}

/**
 * Interactive settings preset management section in L-MPV.
 *
 * Lets the user snapshot the current visual and functional player configuration,
 * switch between presets in one click, share or apply text codes without files,
 * rename, delete, and export/import JSON presets.
 */
export const PresetsSection: React.FC<PresetsSectionProps> = ({ onPresetApplied }) => {
  const { dict } = useTranslation();
  const userPresetsId = useId();
  const builtInPresetsId = useId();

  const [userPresets, setUserPresets] = useState<SettingsPreset[]>(
    () => getPreloadedUserPresets() ?? [],
  );
  const [newPresetName, setNewPresetName] = useState<string>(
    () => getSettingsViewSession().draftPresetName,
  );
  const updateDraftName = useCallback((value: string) => {
    setNewPresetName(value);
    updateSettingsViewSession({ draftPresetName: value });
  }, []);

  const [shareCodeInput, setShareCodeInput] = useState<string>("");
  const [copiedCodeTarget, setCopiedCodeTarget] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>("");
  const [pendingDelete, setPendingDelete] = useState<SettingsPreset | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(
    () => getSavedActivePresetId(),
  );

  const [isUserPresetsOpen, setIsUserPresetsOpen] = useState<boolean>(
    () => readGroupOpen(PRESETS_USER_OPEN_KEY, false),
  );
  const [isBuiltInPresetsOpen, setIsBuiltInPresetsOpen] = useState<boolean>(
    () => readGroupOpen(PRESETS_BUILTIN_OPEN_KEY, false),
  );
  const [hasUserPresetsOpened, setHasUserPresetsOpened] = useState<boolean>(isUserPresetsOpen);
  const [hasBuiltInPresetsOpened, setHasBuiltInPresetsOpened] = useState<boolean>(
    isBuiltInPresetsOpen,
  );
  if (isUserPresetsOpen && !hasUserPresetsOpened) setHasUserPresetsOpened(true);
  if (isBuiltInPresetsOpen && !hasBuiltInPresetsOpened) setHasBuiltInPresetsOpened(true);

  const isMountedRef = useRef<boolean>(true);
  const toastTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const detectTimerRef = useRef<number | null>(null);
  const detectRevisionRef = useRef(0);
  const userPresetsRef = useRef<SettingsPreset[]>([]);
  userPresetsRef.current = userPresets;

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) {
        setToastMessage(null);
      }
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const flashCopiedTarget = useCallback((targetId: string) => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    setCopiedCodeTarget(targetId);
    copiedTimerRef.current = window.setTimeout(() => {
      if (isMountedRef.current) {
        setCopiedCodeTarget(null);
      }
      copiedTimerRef.current = null;
    }, 1800);
  }, []);

  const detectActivePreset = useCallback(async (availablePresets?: SettingsPreset[]) => {
    const revision = ++detectRevisionRef.current;
    try {
      const savedId = getSavedActivePresetId();
      if (!savedId) {
        if (isMountedRef.current && revision === detectRevisionRef.current) {
          setActivePresetId(null);
        }
        return;
      }

      const presetsToCheck = availablePresets || [...userPresetsRef.current, ...BUILT_IN_PRESETS];
      const target = presetsToCheck.find((p) => p.id === savedId);
      if (!target) {
        if (isMountedRef.current && revision === detectRevisionRef.current) {
          saveActivePresetId(null);
          setActivePresetId(null);
        }
        return;
      }

      const currentSnapshot = await captureCurrentSettings("");
      if (!isMountedRef.current || revision !== detectRevisionRef.current) return;
      const currentSettings = currentSnapshot.data;

      if (isSettingsMatchingPreset(currentSettings, target.data)) {
        setActivePresetId(savedId);
      } else {
        saveActivePresetId(null);
        setActivePresetId(null);
      }
    } catch (error) {
      console.error("Failed to check active preset:", error);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    loadPreloadedUserPresets()
      .then((presets) => {
        if (isMountedRef.current) {
          storeUserPresets(presets);
          setUserPresets(presets);
          if (detectTimerRef.current !== null) {
            window.clearTimeout(detectTimerRef.current);
          }
          detectTimerRef.current = window.setTimeout(() => {
            detectTimerRef.current = null;
            if (isMountedRef.current) {
              void detectActivePreset([...presets, ...BUILT_IN_PRESETS]);
            }
          }, 260);
        }
      })
      .catch((err) => {
        console.error("Failed to load presets:", err);
      });

    const handleFocus = () => {
      loadPreloadedUserPresets(false)
        .then((presets) => {
          if (isMountedRef.current) {
            setUserPresets(presets);
          }
        })
        .catch((err) => {
          console.warn("Skipped preset focus refresh:", err);
        });
    };

    const handleSettingsChanged = () => {
      if (detectTimerRef.current !== null) {
        window.clearTimeout(detectTimerRef.current);
      }
      detectTimerRef.current = window.setTimeout(() => {
        detectTimerRef.current = null;
        void detectActivePreset();
      }, 250);
    };

    const handlePresetAppliedEvent = (e: Event) => {
      const customEvent = e as CustomEvent<SettingsPreset>;
      if (customEvent.detail?.id && isMountedRef.current) {
        if (detectTimerRef.current !== null) {
          window.clearTimeout(detectTimerRef.current);
          detectTimerRef.current = null;
        }
        const savedId = getSavedActivePresetId();
        setActivePresetId(savedId === customEvent.detail.id ? customEvent.detail.id : savedId);
      }
    };

    window.addEventListener("focus", handleFocus);
    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-player-theme-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-glass-tint-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-preset-applied", handlePresetAppliedEvent);

    return () => {
      isMountedRef.current = false;
      detectRevisionRef.current += 1;
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-player-theme-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-glass-tint-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-preset-applied", handlePresetAppliedEvent);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (detectTimerRef.current !== null) {
        window.clearTimeout(detectTimerRef.current);
      }
    };
  }, [detectActivePreset]);

  const handleReload = async () => {
    try {
      const presets = await loadUserPresets();
      storeUserPresets(presets);
      setUserPresets(presets);
      void detectActivePreset([...presets, ...BUILT_IN_PRESETS]);
      showToast(dict.settings.presets.toastUpdatedList);
    } catch (err) {
      console.error("Failed to reload presets:", err);
      showToast(dict.settings.presets.toastReloadFail);
    }
  };

  const handleSaveCurrent = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const name = newPresetName.trim();
    if (!name) {
      showToast(dict.settings.presets.toastEnterName);
      return;
    }

    const previous = userPresets;
    try {
      const newPreset = await captureCurrentSettings(name);
      const existingIdx = userPresets.findIndex(
        (p) => p.name.trim().toLowerCase() === name.toLowerCase(),
      );
      let updated: SettingsPreset[];
      let targetId = newPreset.id;

      if (existingIdx !== -1) {
        targetId = userPresets[existingIdx].id;
        updated = [...userPresets];
        updated[existingIdx] = {
          ...newPreset,
          id: targetId,
          createdAt: userPresets[existingIdx].createdAt,
          updatedAt: Date.now(),
        };
        showToast(dict.settings.presets.toastUpdatedPreset(name));
      } else {
        updated = [newPreset, ...userPresets];
        showToast(dict.settings.presets.toastSavedPreset(newPreset.name));
      }
      setUserPresets(updated);
      await saveUserPresets(updated);
      updateDraftName("");
      saveActivePresetId(targetId);
      setActivePresetId(targetId);
    } catch (err) {
      setUserPresets(previous);
      console.error("Failed to save preset:", err);
      showToast(dict.settings.presets.toastSaveFail);
    }
  };

  const handleApply = useCallback(async (preset: SettingsPreset) => {
    try {
      await applySettingsPreset(preset);
      saveActivePresetId(preset.id);
      setActivePresetId(preset.id);
      const displayName =
        preset.isBuiltIn && dict.settings.presets.builtinPresets[preset.id]?.name
          ? dict.settings.presets.builtinPresets[preset.id].name
          : preset.name;
      showToast(dict.settings.presets.toastApplied(displayName));
      onPresetApplied?.(preset);
    } catch (err) {
      console.error("Failed to apply preset:", err);
      showToast(dict.settings.presets.toastApplyFail);
    }
  }, [dict.settings.presets, onPresetApplied, showToast]);

  const handleOverwrite = useCallback(async (preset: SettingsPreset) => {
    const previous = userPresetsRef.current;
    try {
      const fresh = await captureCurrentSettings(preset.name);
      const updated = previous.map((p) =>
        p.id === preset.id ? { ...p, data: fresh.data, updatedAt: Date.now() } : p,
      );
      setUserPresets(updated);
      await saveUserPresets(updated);
      saveActivePresetId(preset.id);
      setActivePresetId(preset.id);
      showToast(dict.settings.presets.toastPresetUpdated(preset.name));
    } catch (err) {
      setUserPresets(previous);
      console.error("Failed to overwrite preset:", err);
      showToast(dict.settings.presets.toastUpdateFail);
    }
  }, [dict.settings.presets, showToast]);

  // Delete user preset using latest ref/storage state to avoid stale closures inside confirm dialog
  const handleDelete = useCallback(async (preset: SettingsPreset) => {
    const previous = userPresetsRef.current;
    const updated = previous.filter((p) => p.id !== preset.id);
    try {
      setUserPresets(updated);
      await saveUserPresets(updated);
      if (getSavedActivePresetId() === preset.id) {
        saveActivePresetId(null);
        setActivePresetId(null);
      }
      showToast(dict.settings.presets.toastDeleted(preset.name));
    } catch (err) {
      setUserPresets(previous);
      console.error("Failed to delete preset:", err);
      showToast(dict.settings.presets.toastSaveFail);
    }
  }, [dict.settings.presets, showToast]);

  // Custom confirmation dialog instead of system window.confirm
  const requestDelete = useCallback((preset: SettingsPreset) => {
    setPendingDelete(preset);
  }, []);

  const cancelDelete = useCallback(() => {
    setPendingDelete(null);
  }, []);

  const confirmDelete = useCallback(() => {
    const target = pendingDelete;
    setPendingDelete(null);
    if (target) void handleDelete(target);
  }, [pendingDelete, handleDelete]);

  // Escape closes the dialog without reaching the global settings handler
  useEffect(() => {
    if (!pendingDelete) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelDelete();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pendingDelete, cancelDelete]);

  const handleStartRename = useCallback((preset: SettingsPreset) => {
    setEditingId(preset.id);
    setEditingName(preset.name);
  }, []);

  const handleCancelRename = useCallback(() => {
    setEditingId(null);
  }, []);

  // Save new preset name
  const handleSaveRename = async (presetId: string) => {
    const trimmed = editingName.trim();
    setEditingId(null);
    if (!trimmed) return;
    const current = userPresets.find((p) => p.id === presetId);
    if (!current || current.name === trimmed) return;
    const previous = userPresets;
    const updated = userPresets.map((p) =>
      p.id === presetId ? { ...p, name: trimmed, updatedAt: Date.now() } : p,
    );
    try {
      setUserPresets(updated);
      await saveUserPresets(updated);
      showToast(dict.settings.presets.toastRenamed(trimmed));
    } catch (err) {
      setUserPresets(previous);
      console.error("Failed to rename preset:", err);
      showToast(dict.settings.presets.toastSaveFail);
    }
  };

  // Native preset import via Windows Explorer
  const handleNativeImport = async () => {
    const previous = userPresets;
    try {
      const imported = await importPresetsFromNativeDialog();
      if (!isMountedRef.current || imported.length === 0) return;
      const updated = [...imported, ...userPresets];
      setUserPresets(updated);
      await saveUserPresets(updated);
      showToast(dict.settings.presets.toastImported(imported.length));
    } catch (err) {
      if (isMountedRef.current) setUserPresets(previous);
      console.error("Failed to import preset:", err);
      showToast(dict.settings.presets.toastImportFail);
    }
  };

  const handleExportSingle = useCallback(async (preset: SettingsPreset) => {
    try {
      const savedPath = await exportPresetToFile(preset);
      if (savedPath) {
        const fileName = savedPath.split(/[/\\]/).pop() || preset.name;
        showToast(dict.settings.presets.toastExported(fileName));
      }
    } catch (err) {
      console.error("Failed to export preset:", err);
      showToast(dict.settings.presets.toastExportFail);
    }
  }, [dict.settings.presets, showToast]);

  const handleExportAll = async () => {
    try {
      const savedPath = await exportAllPresetsToFile(userPresets);
      if (savedPath) {
        const fileName = savedPath.split(/[/\\]/).pop() || "all presets";
        showToast(dict.settings.presets.toastExportAll(fileName));
      }
    } catch (err) {
      console.error("Failed to export all presets:", err);
      showToast(dict.settings.presets.toastExportAllFail);
    }
  };

  const handleOpenFolder = async () => {
    try {
      await openPresetsFolder();
    } catch (err) {
      console.error("Failed to open presets folder:", err);
      showToast(dict.settings.presets.toastOpenFolderFail);
    }
  };

  const showShareCodeDecodeError = useCallback((error: unknown) => {
    if (error instanceof PresetShareCodeError) {
      switch (error.reason) {
        case "empty":
          showToast(dict.settings.presets.toastCodeEmpty);
          return;
        case "not_a_code":
          showToast(dict.settings.presets.toastCodeInvalid);
          return;
        case "unsupported_version":
          showToast(dict.settings.presets.toastCodeUnsupported);
          return;
        case "too_large":
        case "corrupted":
          showToast(dict.settings.presets.toastCodeCorrupted);
          return;
      }
    }
    showToast(dict.settings.presets.toastCodeCorrupted);
  }, [dict.settings.presets, showToast]);

  const handleCopyPresetCode = useCallback(async (preset: SettingsPreset) => {
    try {
      const localizedName =
        preset.isBuiltIn && dict.settings.presets.builtinPresets[preset.id]?.name
          ? dict.settings.presets.builtinPresets[preset.id].name
          : preset.name;
      await copyPresetShareCode({ ...preset, name: localizedName });
      flashCopiedTarget(preset.id);
      showToast(dict.settings.presets.toastCodeCopied(localizedName));
    } catch (err) {
      console.error("Failed to copy preset share code:", err);
      showToast(dict.settings.presets.toastCodeCopyFail);
    }
  }, [dict.settings.presets, flashCopiedTarget, showToast]);

  const handleCopyCurrentCode = useCallback(async () => {
    try {
      const fallbackName = newPresetName.trim() || dict.settings.presets.currentStyleDefaultName;
      const snapshot = await captureCurrentSettings(fallbackName);
      await copyPresetShareCode(snapshot);
      flashCopiedTarget("__current__");
      showToast(dict.settings.presets.toastCurrentCodeCopied);
    } catch (err) {
      console.error("Failed to copy current settings code:", err);
      showToast(dict.settings.presets.toastCodeCopyFail);
    }
  }, [dict.settings.presets, flashCopiedTarget, newPresetName, showToast]);

  const handlePasteClipboardCode = useCallback(async () => {
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error("Clipboard read unavailable");
      }
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        setShareCodeInput(text.trim());
      } else {
        showToast(dict.settings.presets.toastCodeEmpty);
      }
    } catch (err) {
      console.error("Failed to read clipboard for preset share code:", err);
      showToast(dict.settings.presets.toastClipboardReadFail);
    }
  }, [dict.settings.presets, showToast]);

  const handleApplyShareCode = useCallback(async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    let decoded: SettingsPreset;
    try {
      decoded = decodePresetShareCode(shareCodeInput);
    } catch (err) {
      showShareCodeDecodeError(err);
      return;
    }

    try {
      await applySettingsPreset(decoded, { persistActiveId: false });
      setActivePresetId(null);
      setShareCodeInput("");
      showToast(dict.settings.presets.toastApplied(decoded.name));
      onPresetApplied?.(decoded);
    } catch (err) {
      console.error("Failed to apply preset from share code:", err);
      showToast(dict.settings.presets.toastApplyFail);
    }
  }, [dict.settings.presets, onPresetApplied, shareCodeInput, showShareCodeDecodeError, showToast]);

  const handleSaveShareCode = useCallback(async () => {
    let decoded: SettingsPreset;
    try {
      decoded = decodePresetShareCode(shareCodeInput);
    } catch (err) {
      showShareCodeDecodeError(err);
      return;
    }

    const previous = userPresetsRef.current;
    const uniqueName = makeUniquePresetName(decoded.name, previous);
    const presetToSave: SettingsPreset = { ...decoded, name: uniqueName };
    const updated = [presetToSave, ...previous];

    try {
      setUserPresets(updated);
      await saveUserPresets(updated);
    } catch (err) {
      setUserPresets(previous);
      console.error("Failed to save preset from share code:", err);
      showToast(dict.settings.presets.toastSaveFail);
      return;
    }

    setShareCodeInput("");
    if (!isUserPresetsOpen) {
      setIsUserPresetsOpen(true);
      writeGroupOpen(PRESETS_USER_OPEN_KEY, true);
    }

    try {
      await applySettingsPreset(presetToSave);
      saveActivePresetId(presetToSave.id);
      setActivePresetId(presetToSave.id);
      showToast(dict.settings.presets.toastCodeSaved(presetToSave.name));
      onPresetApplied?.(presetToSave);
    } catch (err) {
      console.error("Failed to apply saved preset from share code:", err);
      showToast(dict.settings.presets.toastApplyFail);
    }
  }, [
    dict.settings.presets,
    isUserPresetsOpen,
    onPresetApplied,
    shareCodeInput,
    showShareCodeDecodeError,
    showToast,
  ]);

  return (
    <div className="presets-container">
      {/* ── New preset creation block ── */}
      <div className="presets-creator">
        <div className="presets-creator__header">
          <div className="presets-creator__title">
            <SettingsIcon section>
              <Sparkles size={18} color="var(--accent-text, var(--accent))" />
            </SettingsIcon>
            <span>{dict.settings.presets.saveCurrentTitle}</span>
          </div>
          <button
            type="button"
            className="presets-btn-text"
            onClick={handleNativeImport}
            title={dict.settings.presets.importTitle}
          >
            <Upload size={14} />
            <span>{dict.settings.presets.btnImport}</span>
          </button>
        </div>
        <div className="presets-creator__subtitle">
          {dict.settings.presets.saveDesc}
        </div>
        <form onSubmit={handleSaveCurrent} className="presets-creator__form">
          <input
            type="text"
            aria-label={dict.settings.presets.savePlaceholder}
            className="presets-creator__input"
            placeholder={dict.settings.presets.savePlaceholder}
            value={newPresetName}
            onChange={(e) => updateDraftName(e.target.value)}
          />
          <button type="submit" className="presets-creator__btn-save">
            <Plus size={15} />
            <span>{dict.settings.presets.btnSave}</span>
          </button>
        </form>
      </div>

      {/* ── Shareable preset code block ── */}
      <PresetShareCodeBox
        codeInput={shareCodeInput}
        isCurrentCopied={copiedCodeTarget === "__current__"}
        onCodeInputChange={setShareCodeInput}
        onCopyCurrentCode={handleCopyCurrentCode}
        onPasteClipboard={handlePasteClipboardCode}
        onApplyCode={handleApplyShareCode}
        onSaveCode={handleSaveShareCode}
      />

      {/* Notification toast */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: "8px 14px",
            borderRadius: "var(--radius-sm)",
            background: "var(--surface-accent-subtle)",
            border: "1px solid var(--accent)",
            color: "var(--text-primary)",
            fontSize: "var(--fs-sm)",
            fontWeight: 500,
            animation: "fadeIn var(--t-fast) var(--ease-decelerate)",
          }}
        >
          {toastMessage}
        </div>
      )}

      {/* ── List 1: My saved presets ── */}
      <div>
        <div className="presets-section-heading">
          <button
            type="button"
            className="presets-section-heading__title"
            aria-expanded={isUserPresetsOpen}
            aria-controls={userPresetsId}
            onClick={() =>
              setIsUserPresetsOpen((prev) => {
                const next = !prev;
                writeGroupOpen(PRESETS_USER_OPEN_KEY, next);
                return next;
              })
            }
          >
            <ChevronDown
              size={15}
              className={`presets-section-heading__chevron ${
                !isUserPresetsOpen ? "presets-section-heading__chevron--collapsed" : ""
              }`}
            />
            <SettingsIcon section>
              <Layers size={18} />
            </SettingsIcon>
            <span>{dict.settings.presets.myPresetsLabel(userPresets.length)}</span>
          </button>

          <div className="presets-section-heading__actions">
            <button
              type="button"
              className="presets-btn-text"
              onClick={handleReload}
              title={dict.settings.presets.refreshTitle}
            >
              <RotateCw size={14} />
              <span>{dict.settings.presets.btnRefresh}</span>
            </button>
            <button
              type="button"
              className="presets-btn-text"
              onClick={handleNativeImport}
              title={dict.settings.presets.importTitle}
            >
              <Upload size={14} />
              <span>{dict.settings.presets.btnImport}</span>
            </button>
            {userPresets.length > 0 && (
              <>
                <button
                  type="button"
                  className="presets-btn-text"
                  onClick={handleExportAll}
                  title={dict.settings.presets.exportAllTitle}
                >
                  <Download size={14} />
                  <span>{dict.settings.presets.btnExportAll}</span>
                </button>
                <button
                  type="button"
                  className="presets-btn-text"
                  onClick={handleOpenFolder}
                  title={dict.settings.presets.folderTitle}
                >
                  <FolderOpen size={14} />
                  <span>{dict.settings.presets.btnFolder}</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div
          id={userPresetsId}
          className={`collapse-fold ${isUserPresetsOpen ? "collapse-fold--open" : ""}`}
          inert={!isUserPresetsOpen}
          aria-hidden={!isUserPresetsOpen}
        >
          <div className="collapse-fold__inner">
            <div className="collapse-fold__body mt-4">
              {(isUserPresetsOpen || hasUserPresetsOpened) &&
                (userPresets.length === 0 ? (
                  <EmptyState
                    icon={<Palette size={24} />}
                    title={dict.settings.presets.noPresetsTitle}
                    desc={dict.settings.presets.noPresetsDesc}
                  />
                ) : (
                  <div className="presets-list">
                    {userPresets.map((preset) => (
                      <PresetCard
                        key={preset.id}
                        preset={preset}
                        isApplied={activePresetId === preset.id}
                        isEditing={editingId === preset.id}
                        editingName={editingName}
                        isCodeCopied={copiedCodeTarget === preset.id}
                        onEditingNameChange={setEditingName}
                        onStartRename={handleStartRename}
                        onSaveRename={handleSaveRename}
                        onCancelRename={handleCancelRename}
                        onApply={handleApply}
                        onCopyCode={handleCopyPresetCode}
                        onOverwrite={handleOverwrite}
                        onExportSingle={handleExportSingle}
                        onRequestDelete={requestDelete}
                      />
                    ))}
                  </div>
                ))}
            </div>
          </div>
        </div>
      </div>

      {/* ── List 2: Built-in preset styles ── */}
      <div>
        <div className="presets-section-heading">
          <button
            type="button"
            className="presets-section-heading__title"
            aria-expanded={isBuiltInPresetsOpen}
            aria-controls={builtInPresetsId}
            onClick={() =>
              setIsBuiltInPresetsOpen((prev) => {
                const next = !prev;
                writeGroupOpen(PRESETS_BUILTIN_OPEN_KEY, next);
                return next;
              })
            }
          >
            <ChevronDown
              size={15}
              className={`presets-section-heading__chevron ${
                !isBuiltInPresetsOpen ? "presets-section-heading__chevron--collapsed" : ""
              }`}
            />
            <SettingsIcon section>
              <Sparkles size={18} />
            </SettingsIcon>
            <span>{dict.settings.presets.builtinLabel(BUILT_IN_PRESETS.length)}</span>
          </button>
        </div>

        <div
          id={builtInPresetsId}
          className={`collapse-fold ${isBuiltInPresetsOpen ? "collapse-fold--open" : ""}`}
          inert={!isBuiltInPresetsOpen}
          aria-hidden={!isBuiltInPresetsOpen}
        >
          <div className="collapse-fold__inner">
            <div className="collapse-fold__body mt-4">
              {(isBuiltInPresetsOpen || hasBuiltInPresetsOpened) && (
                <div className="presets-list">
                  {BUILT_IN_PRESETS.map((preset) => (
                    <PresetCard
                      key={preset.id}
                      preset={preset}
                      isApplied={activePresetId === preset.id}
                      isEditing={false}
                      editingName=""
                      isCodeCopied={copiedCodeTarget === preset.id}
                      onEditingNameChange={setEditingName}
                      onStartRename={handleStartRename}
                      onSaveRename={handleSaveRename}
                      onCancelRename={handleCancelRename}
                      onApply={handleApply}
                      onCopyCode={handleCopyPresetCode}
                      onOverwrite={handleOverwrite}
                      onExportSingle={handleExportSingle}
                      onRequestDelete={requestDelete}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {pendingDelete && (
        <PresetDeleteDialog
          preset={pendingDelete}
          onCancel={cancelDelete}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  );
};
