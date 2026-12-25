import { backendReady, backendNeedsUpdate, upscaleErrorMessage } from "../../../utils/upscaleCompatibility";
import { useTranslation } from "../../../i18n/LanguageContext";
import React, { useState, useEffect, useCallback, useRef, useId } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Zap,
  FolderOpen,
  Layers,
} from "lucide-react";
import { ChevronMorphIcon } from "../../common/ChevronMorphIcon";
import {
  getCustomHotkeys,
  saveCustomHotkeys,
  isCodeReservedForUpscaleOff,
  isMouseScopeCompatible,
} from "../../../utils/hotkeyUtils";
import { getFavoriteModel, toggleFavoriteModel } from "../../../utils/favoriteModel";
import {
  ModelFileItem,
  GpuHardwareInfo,
  UpscaleStatus,
  UpscaleSettings,
  UpscaleRuntimeState,
  DownloadProgressPayload,
  UpscaleCompileProgress,
} from "../../upscale/types";
import {
  DndContext,
  closestCenter,
  MeasuringStrategy,
  KeyboardSensor,
  MouseSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { BackendSelector } from "../../upscale/BackendSelector";
import { UpscaleRuntimeBanner } from "../../upscale/UpscaleRuntimeBanner";
import { describeDownloadStage } from "../../upscale/downloadStage";
import { ModelListItem } from "../../upscale/ModelListItem";
import { EyeMorphIcon } from "../../common/EyeMorphIcon";
import {
  getPreloadedUpscaleStatus,
  loadPreloadedUpscaleStatus,
  storeUpscaleStatus,
} from "../lib/settingsTabPreload";
import { SectionHeader, EmptyState } from "../components/SettingBlocks";

export type {
  ModelFileItem,
  GpuHardwareInfo,
  UpscaleStatus,
  UpscaleSettings,
  DownloadProgressPayload,
  UpscaleCompileProgress,
};

interface UpscalingSettingsSectionProps {
  onClose?: () => void;
  onRecordingChange?: (isRecording: boolean) => void;
}

/**
 * Real-time video upscaling management tab (AI Upscaling).
 */
export const UpscalingSettingsSection: React.FC<UpscalingSettingsSectionProps> = ({
  onClose: _onClose,
  onRecordingChange,
}) => {
  const { dict } = useTranslation();
  const modelListId = useId();

  // Synchronous read of preloaded cache: first paint is already complete
  // (models list + GPU), settings window does not jump when data arrives.
  const [status, setStatus] = useState<UpscaleStatus | null>(() => getPreloadedUpscaleStatus());
  const [loading, setLoading] = useState<boolean>(() => getPreloadedUpscaleStatus() === null);
  const [isDownloadingEngine, setIsDownloadingEngine] = useState<boolean>(false);
  const [isDeletingEngine, setIsDeletingEngine] = useState<boolean>(false);
  const [compilingModel, setCompilingModel] = useState<string | null>(null);
  const [compileProgress, setCompileProgress] = useState<Record<string, UpscaleCompileProgress>>({});
  const [engineSuccessMessage, setEngineSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [runtimeState, setRuntimeState] = useState<UpscaleRuntimeState | null>(null);
  const [downloadProgressText, setDownloadProgressText] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressPayload | null>(null);

  // Hotkeys
  const [customHotkeys, setCustomHotkeys] = useState<Record<string, string[]>>(() => getCustomHotkeys());
  const [recordingActionId, setRecordingActionId] = useState<string | null>(null);

  // Hide detailed model names (compact view showing only filename and size)
  const [hideModelNames, setHideModelNames] = useState<boolean>(() => {
    try {
      return localStorage.getItem("l-mpv-hide-model-names") === "true";
    } catch {
      return false;
    }
  });
  const [isModelsListOpen, setIsModelsListOpen] = useState(false);
  const [hasModelsListOpened, setHasModelsListOpened] = useState(false);
  if (isModelsListOpen && !hasModelsListOpened) setHasModelsListOpened(true);

  // Default favorite model (star, issue #7): stored by filename
  // so it survives list reordering.
  const [favoriteModel, setFavoriteModelState] = useState<string>(() => getFavoriteModel());

  const handleToggleFavorite = (filename: string) => {
    setFavoriteModelState(toggleFavoriteModel(filename));
  };

  const toggleHideModelNames = () => {
    const next = !hideModelNames;
    setHideModelNames(next);
    try {
      localStorage.setItem("l-mpv-hide-model-names", next ? "true" : "false");
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (e) {
      setHideModelNames(!next);
      console.error(dict.settings.upscaling.errSaveHideModels, e);
    }
  };

  const ignoreClickUntilRef = useRef<number>(0);

  const persistModelOrder = async (newModels: ModelFileItem[]) => {
    const order = newModels.map((m) => m.filename);
    try {
      await invoke("save_models_order", { order });
      localStorage.setItem("l-mpv-upscale-models-order", JSON.stringify(order));
      const remappedModels = newModels.map((model, index) => ({ ...model, slot: index < 9 ? index + 1 : 0 }));
      if (status) {
        const nextStatus = { ...status, models: remappedModels };
        storeUpscaleStatus(nextStatus);
        setStatus(nextStatus);
      }
      const selectedName = localStorage.getItem("l-mpv-upscale-selected-model") || settings.selected_model;
      const savedSlot = Number(localStorage.getItem("l-mpv-upscale-slot") ?? settings.active_slot);
      const selected = remappedModels.find((model) => model.filename === selectedName);
      if (((savedSlot >= 1 && savedSlot <= 9) || savedSlot >= 2000) && selected && selected.slot > 0) {
        // Storage must be current before synchronous settings-changed listeners run.
        localStorage.setItem("l-mpv-upscale-slot", String(selected.slot));
        setSettings(current => current.selected_model === selectedName
          ? { ...current, active_slot: selected.slot } : current);
      }
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (err) {
      console.error(dict.settings.upscaling.errSaveOrder, err);
    }
  };

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 4,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    if (compilingModel) return;
    const { active, over } = event;
    if (over && active.id !== over.id && status?.models) {
      const oldIndex = status.models.findIndex((m) => m.filename === active.id);
      const newIndex = status.models.findIndex((m) => m.filename === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        const newModels = arrayMove(status.models, oldIndex, newIndex);
        await persistModelOrder(newModels);
      }
    }
  };

  const [settings, setSettings] = useState<UpscaleSettings>(() => {
    try {
      const savedMode = (localStorage.getItem("l-mpv-upscale-mode") as "off" | "ai") || "off";
      const savedBackend = (localStorage.getItem("l-mpv-upscale-backend") as "DirectML" | "TensorRT") || "DirectML";
      const savedSlot = Number(localStorage.getItem("l-mpv-upscale-slot") || 1001);
      const savedModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";
      return {
        mode: savedMode,
        active_slot: savedSlot,
        backend: savedBackend,
        selected_model: savedModel,
      };
    } catch {
      return {
        mode: "off",
        active_slot: 1001,
        backend: "DirectML",
        selected_model: "",
      };
    }
  });

  const isMountedRef = useRef<boolean>(true);
  const isInitialLoadedRef = useRef<boolean>(false);
  const refreshInProgressRef = useRef<Promise<void> | null>(null);
  const compileTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const downloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyingSettingsRef = useRef(false);

  // Load subsystem status and list of available models
  const refreshStatus = useCallback(async () => {
    if (refreshInProgressRef.current) {
      return refreshInProgressRef.current;
    }
    const promise = (async () => {
      try {
        // Show loading flag only on the very first open when no data exists yet
        // (with preloaded cache, skeleton does not flash — full content immediately)
        if (isMountedRef.current && !isInitialLoadedRef.current && !getPreloadedUpscaleStatus()) {
          setLoading(true);
        }
        const currentStatus = await loadPreloadedUpscaleStatus(true);
        if (isMountedRef.current) {
          storeUpscaleStatus(currentStatus);
          setStatus(currentStatus);
          // Clear status load error on success
          setErrorMessage((prev) =>
            prev === dict.settings.upscaling.errStatus ? null : prev
          );
        }
      } catch (err) {
        console.error(dict.settings.upscaling.errStatusLoad, err);
        if (isMountedRef.current) {
          setErrorMessage(dict.settings.upscaling.errStatus);
        }
      } finally {
        isInitialLoadedRef.current = true;
        if (isMountedRef.current) {
          setLoading(false);
        }
        refreshInProgressRef.current = null;
      }
    })();
    refreshInProgressRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    refreshStatus();
    void invoke<UpscaleRuntimeState>("get_upscale_runtime_state")
      .then((snapshot) => {
        if (!isMountedRef.current) return;
        setRuntimeState((prev) => (!prev || snapshot.seq >= prev.seq ? snapshot : prev));
      })
      .catch(() => {});

    const runtimePromise = listen<UpscaleRuntimeState>("upscale-runtime-state", (event) => {
      if (!isMountedRef.current) return;
      const snapshot = event.payload;
      setRuntimeState((prev) => (!prev || snapshot.seq >= prev.seq ? snapshot : prev));
    });

    const progressPromise = listen<DownloadProgressPayload>("upscale-download-progress", (event) => {
      if (!isMountedRef.current) return;
      const payload = event.payload;
      setDownloadProgress(payload);
      const stageText = describeDownloadStage(
        payload,
        dict.settings.upscaling.downloadStage,
      );
      if (stageText) {
        setDownloadProgressText(stageText);
      }
      if (payload.is_finished) {
        if (payload.error) {
          setIsDownloadingEngine(false);
          setErrorMessage(dict.settings.upscaling.errLoadStage(payload.error));
          if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
          downloadTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) {
              setDownloadProgress(null);
              setDownloadProgressText(null);
            }
          }, 4000);
        } else {
          setEngineSuccessMessage(dict.settings.upscaling.successEngine(stageText ?? ""));
          setErrorMessage(null);
          refreshStatus();
          if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
          downloadTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) {
              setIsDownloadingEngine(false);
              setDownloadProgress(null);
              setDownloadProgressText(null);
            }
          }, 3000);
        }
      } else if (payload.error) {
        setIsDownloadingEngine(false);
        setErrorMessage(dict.settings.upscaling.errLoadStage(payload.error));
        if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
        downloadTimerRef.current = setTimeout(() => {
          if (isMountedRef.current) {
            setDownloadProgress(null);
            setDownloadProgressText(null);
          }
        }, 4000);
      }
    });

    const compilePromise = listen<UpscaleCompileProgress>("upscale-compile-progress", (event) => {
      if (!isMountedRef.current) return;
      const p = event.payload;
      setCompileProgress((prev) => ({ ...prev, [p.filename]: p }));
      if (!p.is_finished) setCompilingModel(p.filename);
      if (p.is_finished) {
        setCompilingModel((curr) => (curr === p.filename ? null : curr));
        if (p.error) {
          setErrorMessage(dict.settings.upscaling.errCompile(p.filename, p.error));
        } else {
          setEngineSuccessMessage(dict.settings.upscaling.successCompile(p.filename));
        }
        refreshStatus();
        if (compileTimersRef.current[p.filename]) {
          clearTimeout(compileTimersRef.current[p.filename]);
        }
        compileTimersRef.current[p.filename] = setTimeout(() => {
          if (isMountedRef.current) {
            setCompileProgress((prev) => {
              const copy = { ...prev };
              delete copy[p.filename];
              return copy;
            });
            delete compileTimersRef.current[p.filename];
          }
        }, 3000);
      }
    });

    const handleSettingsChanged = () => {
      if (isMountedRef.current) {
        setCustomHotkeys(getCustomHotkeys());
        setFavoriteModelState(getFavoriteModel());
        const savedMode = (localStorage.getItem("l-mpv-upscale-mode") as "off" | "ai") || "off";
        const savedBackend = (localStorage.getItem("l-mpv-upscale-backend") as "DirectML" | "TensorRT") || "DirectML";
        const savedSlot = Number(localStorage.getItem("l-mpv-upscale-slot") || 1001);
        const savedModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";
        setSettings({
          mode: savedMode,
          active_slot: savedSlot,
          backend: savedBackend,
          selected_model: savedModel,
        });
      }
    };

    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);

    return () => {
      isMountedRef.current = false;
      runtimePromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
      progressPromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
      compilePromise.then((unlisten) => unlisten && unlisten()).catch(() => {});
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
      if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
      Object.values(compileTimersRef.current).forEach((t) => clearTimeout(t));
    };
  }, [refreshStatus]);

  const persistSettings = (next: UpscaleSettings) => {
    setSettings(next);
    localStorage.setItem("l-mpv-upscale-mode", next.mode);
    localStorage.setItem("l-mpv-upscale-backend", next.backend);
    localStorage.setItem("l-mpv-upscale-slot", String(next.active_slot));
    localStorage.setItem("l-mpv-upscale-selected-model", next.selected_model);
  };

  // Preflight rejection leaves the old filter running, so retain its selection.
  const updateSettings = async (partial: Partial<UpscaleSettings>) => {
    if (applyingSettingsRef.current) {
      setErrorMessage(dict.settings.upscaling.upscaleBusy);
      return;
    }
    const previous = settings;
    const updated: UpscaleSettings = { ...previous, ...partial };
    setErrorMessage(null);
    if (updated.mode === "ai" && !backendReady(status, updated.backend)) {
      setErrorMessage(status?.player_update_required ? dict.settings.upscaling.playerUpdateRequired
        : backendNeedsUpdate(status, updated.backend) ? dict.settings.upscaling.runtimeUpdateRequired
        : dict.settings.upscaling.errNeedBackend(updated.backend));
      return;
    }
    applyingSettingsRef.current = true;
    persistSettings(updated);
    try {
      await invoke("apply_upscale_settings", { settings: updated });
    } catch (err) {
      const text = String(err);
      setErrorMessage(upscaleErrorMessage(err, dict));
      if (text.includes("UPSCALE_FILTER_FAILED")) {
        // Backend already disabled the failed filter and cleared applied state.
        persistSettings({ ...updated, mode: "off" });
      } else if (text.includes("UPSCALE_")) {
        persistSettings(previous);
      } else {
        // A native filter failure may have removed the old filter already.
        await invoke("apply_upscale_settings", { settings: { ...updated, mode: "off" } }).catch(console.error);
        persistSettings({ ...updated, mode: "off" });
      }
    } finally {
      applyingSettingsRef.current = false;
    }
  };

  const handleSelectBackend = async (backend: "DirectML" | "TensorRT") => {
    if (settings.mode === "ai") await updateSettings({ backend });
    else { persistSettings({ ...settings, backend }); setErrorMessage(null); }
  };

  // Open models/onnx/ folder in Explorer
  const handleOpenModelsFolder = async () => {
    try {
      await invoke("open_models_folder");
    } catch (err) {
      console.error(dict.settings.upscaling.errOpenModels, err);
    }
  };

  // Open active logs directory in Explorer
  const handleOpenLogsFolder = async () => {
    try {
      await invoke("open_logs_folder");
    } catch (err) {
      console.error("Failed to open logs folder:", err);
    }
  };

  // Open inference/ runtime folder in Explorer
  const handleOpenInferenceFolder = async () => {
    try {
      await invoke("open_inference_folder");
    } catch (err) {
      console.error(dict.settings.upscaling.errOpenEngines, err);
    }
  };

  // Background download of inference libraries with progress bar
  const handleDownloadEngine = async () => {
    if (downloadTimerRef.current) {
      clearTimeout(downloadTimerRef.current);
      downloadTimerRef.current = null;
    }
    setIsDownloadingEngine(true);
    setEngineSuccessMessage(null);
    setErrorMessage(null);
    setDownloadProgress(null);
    const engineName = settings.backend;
    const isTrt = engineName === "TensorRT";
    const sm = status?.gpu_info?.sm_architecture || "sm";
    setDownloadProgressText(
      isTrt
        ? dict.settings.upscaling.prepTensorRt(sm)
        : dict.settings.upscaling.prepDirectMl
    );
    try {
      await invoke<string>("download_inference_engine", { engine: engineName });
      // Progress completion event carries the localized success banner; only populate fallback if not set yet.
      setEngineSuccessMessage((current) =>
        current ?? dict.settings.upscaling.successInstallLibs(""),
      );
      setErrorMessage(null);
      await refreshStatus();
    } catch (err) {
      console.error(dict.settings.upscaling.errDownloadLibs, err);
      setErrorMessage(dict.settings.upscaling.errEngineDownload(upscaleErrorMessage(err, dict)));
      setIsDownloadingEngine(false);
      if (downloadTimerRef.current) clearTimeout(downloadTimerRef.current);
      downloadTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          setDownloadProgress(null);
          setDownloadProgressText(null);
        }
      }, 4000);
    }
  };

  // Remove selected engine
  const handleDeleteEngine = async () => {
    setIsDeletingEngine(true);
    setEngineSuccessMessage(null);
    setErrorMessage(null);
    try {
      const res = await invoke<string>("delete_inference_engine", { backend: settings.backend });
      setEngineSuccessMessage(dict.settings.upscaling.successRemoveLibs(res));

      // If AI mode was active with this engine, disable it
      if (settings.mode === "ai") {
        const offSettings: UpscaleSettings = { ...settings, mode: "off" };
        setSettings(offSettings);
        localStorage.setItem("l-mpv-upscale-mode", "off");
        await invoke("apply_upscale_settings", { settings: offSettings });
      }

      await refreshStatus();
    } catch (err) {
      console.error(dict.settings.upscaling.errRemoveLibs, err);
      setErrorMessage(dict.settings.upscaling.errRemoveEngine(upscaleErrorMessage(err, dict)));
    } finally {
      setIsDeletingEngine(false);
    }
  };

  // Background precompilation of TensorRT .engine for 1080p
  const handlePrecompileModel = async (model: ModelFileItem) => {
    if (!backendReady(status, "TensorRT")) {
      setErrorMessage(status?.player_update_required ? dict.settings.upscaling.playerUpdateRequired : dict.settings.upscaling.runtimeUpdateRequired);
      return;
    }
    if (compilingModel) return;
    if (compileTimersRef.current[model.filename]) {
      clearTimeout(compileTimersRef.current[model.filename]);
      delete compileTimersRef.current[model.filename];
    }
    setCompilingModel(model.filename);
    setErrorMessage(null);
    setEngineSuccessMessage(null);
    try {
      const res = await invoke<string>("precompile_model_engine_1080p", {
        slot: model.slot,
        filename: model.filename,
      });
      setEngineSuccessMessage(dict.settings.upscaling.successOptimized(res));
      await refreshStatus();
    } catch (err) {
      console.error(dict.settings.upscaling.errModelCompile, err);
      setErrorMessage(dict.settings.upscaling.errModelCompileDetail(upscaleErrorMessage(err, dict)));
      setCompilingModel(null);
    }
  };


  // Assign hotkey for model (from keyboard)
  const handleKeyRecord = (e: React.KeyboardEvent, actionId: string) => {
    e.preventDefault();
    e.stopPropagation();

    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) {
      return;
    }

    if (e.key === "Escape") {
      setRecordingActionId(null);
      return;
    }

    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
    if (e.shiftKey) parts.push("Shift");
    if (e.altKey) parts.push("Alt");
    parts.push(e.code || e.key);
    const newCode = parts.join("+");

    // Shift+1 is reserved for disabling upscaling — forbidden for models.
    // Keep recording open so the user can press another combination.
    if (isCodeReservedForUpscaleOff(newCode, actionId)) {
      setErrorMessage(dict.settings.upscaling.errShift1);
      return;
    }

    const updated = { ...customHotkeys };
    const isMouse = newCode.startsWith("Mouse");
    for (const otherId of Object.keys(updated)) {
      if (otherId === actionId) continue;
      if (isMouse && isMouseScopeCompatible(actionId, otherId)) continue;
      if (updated[otherId]?.includes(newCode)) {
        updated[otherId] = updated[otherId].filter((c) => c !== newCode);
      }
    }
    updated[actionId] = [newCode];
    setCustomHotkeys(updated);
    saveCustomHotkeys(updated);
    setRecordingActionId(null);
  };

  // Assign mouse button for model
  const handleMouseRecord = (e: React.MouseEvent, actionId: string) => {
    e.preventDefault();
    e.stopPropagation();
    ignoreClickUntilRef.current = Date.now() + 400;
    const btnMap: Record<number, string> = { 0: "MouseLeft", 1: "MouseMiddle", 2: "MouseRight" };
    const newCode = btnMap[e.button] || `MouseButton${e.button}`;
    const updated = { ...customHotkeys };
    for (const otherId of Object.keys(updated)) {
      if (otherId === actionId) continue;
      if (isMouseScopeCompatible(actionId, otherId)) continue;
      if (updated[otherId]?.includes(newCode)) {
        updated[otherId] = updated[otherId].filter((c) => c !== newCode);
      }
    }
    updated[actionId] = [newCode];
    setCustomHotkeys(updated);
    saveCustomHotkeys(updated);
    setRecordingActionId(null);
  };

  // Toggle hotkey recording mode
  const handleStartRecordKey = (actionId: string) => {
    if (Date.now() < ignoreClickUntilRef.current) {
      return;
    }
    setRecordingActionId((prev) => (prev === actionId ? null : actionId));
  };

  // Sync recording state with parent window to block tab switching/closing
  useEffect(() => {
    if (onRecordingChange) {
      onRecordingChange(recordingActionId !== null);
    }
  }, [recordingActionId, onRecordingChange]);

  // Global intercept of Escape and outside clicks while model hotkey recording is active
  useEffect(() => {
    if (!recordingActionId) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setRecordingActionId(null);
      }
    };

    const handleGlobalMouseDown = (e: MouseEvent) => {
      if (Date.now() < ignoreClickUntilRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest("[data-hotkey-recording='true']")) {
        return;
      }
      setRecordingActionId(null);
    };

    window.addEventListener("keydown", handleGlobalKeyDown, true);
    window.addEventListener("mousedown", handleGlobalMouseDown, true);

    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown, true);
      window.removeEventListener("mousedown", handleGlobalMouseDown, true);
    };
  }, [recordingActionId]);

  const isAiActive = settings.mode === "ai";

  return (
    <div className="settings-stack">
      {/* 1. Primary operating mode selection */}
      <div className="glass-section settings-group-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}><SectionHeader icon={<Zap size={16} />} title={dict.settings.upscaling.modeTitle} desc={dict.settings.upscaling.modeDesc} /></div>

          {/* Interactive On / Off toggle button */}
          <button
            type="button"
            className={`btn ${isAiActive ? "btn--primary" : "btn--secondary"}`}
            onClick={() => updateSettings({ mode: isAiActive ? "off" : "ai" })}
            title={isAiActive ? dict.settings.upscaling.toggleOff : dict.settings.upscaling.toggleOn}
            style={{ borderRadius: "var(--radius-control)", padding: "6px 14px", fontWeight: 600, fontSize: "var(--fs-sm)" }}
            >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: "currentColor",
                boxShadow: "none",
                display: "inline-block",
              }}
            />
            {isAiActive ? dict.settings.upscaling.statusOn : dict.settings.upscaling.statusOff}
          </button>
        </div>

        <UpscaleRuntimeBanner
          runtimeState={runtimeState}
          fallbackError={errorMessage}
          onOpenLogs={handleOpenLogsFolder}
        />
      </div>

      {/* 2. Inference backend configuration (DirectML / TensorRT) and engine download with progress bar */}
      <BackendSelector
        status={status}
        settings={settings}
        isDownloadingEngine={isDownloadingEngine}
        isDeletingEngine={isDeletingEngine}
        downloadProgressText={downloadProgressText}
        downloadProgress={downloadProgress}
        engineSuccessMessage={engineSuccessMessage}
        errorMessage={runtimeState?.phase === "failed" ? null : errorMessage}
        onSelectBackend={handleSelectBackend}
        onOpenInferenceFolder={handleOpenInferenceFolder}
        onDownloadEngine={handleDownloadEngine}
        onDeleteEngine={handleDeleteEngine}
        onError={(msg) => setErrorMessage(msg)}
      />

      {/* 3. Universal ONNX model library (`models/onnx/`) with keybindings */}
      <div className="glass-section glass-section--compact settings-group-card col col-gap-4">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={isModelsListOpen}
          aria-controls={modelListId}
          onClick={() => setIsModelsListOpen((prev) => !prev)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setIsModelsListOpen((prev) => !prev);
            }
          }}
          style={{ cursor: "pointer" }}
          >
          <SectionHeader
            icon={<Layers size={17} />}
            title={dict.settings.upscaling.folderTitle}
          desc={dict.settings.upscaling.folderDesc(status?.models_count || 0)}
          right={
            <>
              <button
                type="button"
                className="btn btn--secondary btn--icon"
                onClick={(event) => {
                  event.stopPropagation();
                  setIsModelsListOpen((prev) => !prev);
                }}
                title={
                  isModelsListOpen
                    ? dict.settings.upscaling.btnCollapseModels
                    : dict.settings.upscaling.btnExpandModels
                }
                aria-label={
                  isModelsListOpen
                    ? dict.settings.upscaling.btnCollapseModels
                    : dict.settings.upscaling.btnExpandModels
                }
                aria-expanded={isModelsListOpen}
                aria-controls={modelListId}
                style={{ width: 28, height: 28, minWidth: 28, padding: 0 }}
                >
                <ChevronMorphIcon collapsed={!isModelsListOpen} mode="down-right" size={16} />
              </button>

              <button
                type="button"
                className="btn btn--secondary btn--icon"
                onClick={(event) => {
                  event.stopPropagation();
                  toggleHideModelNames();
                }}
                title={hideModelNames ? dict.settings.upscaling.btnShowNames : dict.settings.upscaling.btnHideNames}
                aria-label={hideModelNames ? dict.settings.upscaling.btnShowNames : dict.settings.upscaling.btnHideNames}
                style={{ width: 28, height: 28, minWidth: 28, padding: 0 }}
                >
                <EyeMorphIcon off={hideModelNames} size={16} />
              </button>

              <button
                type="button"
                className="btn btn--secondary btn--icon"
                onClick={(event) => {
                  event.stopPropagation();
                  handleOpenModelsFolder();
                }}
                title={dict.settings.upscaling.btnOpenFolderTitle}
                aria-label={dict.settings.upscaling.btnOpenFolderTitle}
                style={{ width: 28, height: 28, minWidth: 28, padding: 0 }}
                >
                <FolderOpen size={16} />
              </button>
            </>
          }
          />
        </div>

        <div id={modelListId} className={`collapse-fold ${isModelsListOpen ? "collapse-fold--open" : ""}`} inert={!isModelsListOpen} aria-hidden={!isModelsListOpen}>
          <div className="collapse-fold__inner">
            <div className="collapse-fold__body">
              {(isModelsListOpen || hasModelsListOpened) && (
                <div
                  style={{
                    maxHeight: 220,
                    minHeight: 80,
                    overflowY: "auto",
                    display: "flex",
                    flexDirection: "column",
                    gap: "var(--space-3)",
                    padding: "5px 6px",
                    margin: "2px -6px 0",
                    boxSizing: "border-box",
                  }}
                  >
                  {loading && !status ? (
                    <EmptyState loading title={dict.settings.upscaling.loadingModels} />
                  ) : status?.models && status.models.length> 0 ? (
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      measuring={{ droppable: { strategy: MeasuringStrategy.WhileDragging, frequency: 32 } }}
                      onDragEnd={handleDragEnd}
                      >
                      <SortableContext
                        items={status.models.slice(0, 9).map((m) => m.filename)}
                        strategy={verticalListSortingStrategy}
                        >
                        {status.models.slice(0, 9).map((model, idx) => {
                          const actionId = `upscaleNet${idx + 1}`;
                          return (
                            <ModelListItem
                              key={model.filename}
                              model={model}
                              idx={idx}
                              isSelected={settings.active_slot === model.slot || settings.selected_model === model.filename}
                              isFavorite={favoriteModel === model.filename}
                              onToggleFavorite={() => handleToggleFavorite(model.filename)}
                              hideModelNames={hideModelNames}
                              customHotkeys={customHotkeys}
                              recordingActionId={recordingActionId}
                              supportsTensorrt={!!status.gpu_info?.supports_tensorrt}
                              compilingModel={compilingModel}
                              compileProgressItem={compileProgress[model.filename]}
                              onSelect={() => updateSettings({ active_slot: model.slot, selected_model: model.filename })}
                              onPrecompile={() => handlePrecompileModel(model)}
                              onStartRecordKey={() => handleStartRecordKey(actionId)}
                              onKeyRecord={(e) => handleKeyRecord(e, actionId)}
                              onMouseRecord={(e) => handleMouseRecord(e, actionId)}
                            />
                          );
                        })}
                      </SortableContext>
                    </DndContext>
                  ) : (
                    <EmptyState
                      icon={<Layers size={24} />}
                      title={dict.settings.upscaling.noModelsTitle}
                      desc={dict.settings.upscaling.noModelsDesc}
                      action={
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleOpenModelsFolder();
                  }}
                  >
                          <FolderOpen size={14} /> {dict.settings.upscaling.btnOpenFolder}
                        </button>
                      }
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
