import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  AppUpdatePhase,
  UpdateInfo,
} from "../components/modals/update/updateTypes";
import { getDict, getEffectiveLocale } from "../i18n";

export type { AppUpdatePhase };

export interface UpdateProgressPayload {
  downloaded: number;
  total: number;
  percentage: number;
}

export interface AppUpdaterController {
  phase: AppUpdatePhase;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  stagedVersion: string | null;
  targetRelease: UpdateInfo | null;
  errorMessage: string | null;
  startBackgroundUpdate: (release: UpdateInfo) => Promise<void>;
  restartToApply: () => Promise<void>;
  clearError: () => void;
}

/**
 * Centralized background application update controller.
 * Downloads and verifies updates without interrupting video playback.
 */
export function useAppUpdater(): AppUpdaterController {
  const [phase, setPhase] = useState<AppUpdatePhase>("idle");
  const [progress, setProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [stagedVersion, setStagedVersion] = useState<string | null>(null);
  const [targetRelease, setTargetRelease] = useState<UpdateInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const phaseRef = useRef<AppUpdatePhase>("idle");

  const setPhaseSynced = useCallback((next: AppUpdatePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  useEffect(() => {
    let disposed = false;

    invoke<string | null>("get_staged_update_version")
      .then((ver) => {
        if (!disposed && !inFlightRef.current && ver) {
          setStagedVersion(ver);
          setProgress(100);
          setPhaseSynced("ready");
        }
      })
      .catch(() => {});

    const unlistenProgress = listen<UpdateProgressPayload>(
      "update-download-progress",
      (event) => {
        if (disposed) return;
        setProgress(Math.min(100, Math.max(0, event.payload.percentage)));
        setDownloadedBytes(event.payload.downloaded);
        setTotalBytes(event.payload.total);
      }
    );

    const unlistenReady = listen<string>("update-staged-ready", (event) => {
      if (disposed || inFlightRef.current) return;
      setStagedVersion(event.payload);
      setProgress(100);
      setPhaseSynced("ready");
    });

    return () => {
      disposed = true;
      unlistenProgress.then((u) => u && u()).catch(() => {});
      unlistenReady.then((u) => u && u()).catch(() => {});
    };
  }, [setPhaseSynced]);

  const startBackgroundUpdate = useCallback(async (release: UpdateInfo) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setTargetRelease(release);
    setStagedVersion(null);
    setErrorMessage(null);
    setProgress(0);
    setDownloadedBytes(0);
    setTotalBytes(0);
    setPhaseSynced("downloading");

    try {
      const ver = await invoke<string>("download_and_stage_update", {
        tag: release.latest_version,
      });
      setStagedVersion(ver);
      setProgress(100);
      setPhaseSynced("ready");
    } catch (err: unknown) {
      const locale = getEffectiveLocale();
      const d = getDict(locale);
      const rawMsg =
        typeof err === "string"
          ? err
          : err instanceof Error
          ? err.message
          : "";
      const hasCyrillic = /[\u0400-\u04FF]/.test(rawMsg);
      const msg =
        rawMsg && (locale === "ru" || !hasCyrillic)
          ? rawMsg
          : d.updateModal.downloadErrorFallback;
      console.error("Ошибка фонового обновления L-MPV:", err);
      setErrorMessage(msg);
      setPhaseSynced("error");
    } finally {
      inFlightRef.current = false;
    }
  }, [setPhaseSynced]);

  const restartToApply = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setErrorMessage(null);
    setPhaseSynced("restarting");
    try {
      await invoke("restart_and_apply_update");
    } catch (err: unknown) {
      inFlightRef.current = false;
      const locale = getEffectiveLocale();
      const d = getDict(locale);
      const rawMsg =
        typeof err === "string"
          ? err
          : err instanceof Error
          ? err.message
          : "";
      const hasCyrillic = /[\u0400-\u04FF]/.test(rawMsg);
      const msg =
        rawMsg && (locale === "ru" || !hasCyrillic)
          ? rawMsg
          : d.updateModal.restartErrorFallback;
      console.error("Ошибка перезапуска для обновления L-MPV:", err);
      setErrorMessage(msg);
      setPhaseSynced("error");
    }
  }, [setPhaseSynced]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
    if (phaseRef.current === "error") {
      setTargetRelease(null);
      setPhaseSynced("idle");
    }
  }, [setPhaseSynced]);

  return {
    phase,
    progress,
    downloadedBytes,
    totalBytes,
    stagedVersion,
    targetRelease,
    errorMessage,
    startBackgroundUpdate,
    restartToApply,
    clearError,
  };
}
