import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TranslationDict } from "../../../i18n/types";
import type { UpdateInfo } from "../../modals/UpdateModal";

type UpdateMessages = Pick<TranslationDict["settings"]["integration"],
  "updateFound" | "upToDate" | "checkFailed" | "fallbackReleaseNotes">;
type UpdateAction = "check" | "version";

interface SettingsUpdatesOptions {
  isPresent: boolean;
  appVersion: string;
  messages: UpdateMessages;
  onShowUpdate?: (info: UpdateInfo) => void;
}

export function useSettingsUpdates({ isPresent, appVersion, messages, onShowUpdate }: SettingsUpdatesOptions) {
  const [pending, setPending] = useState<UpdateAction | null>(null);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const [foundUpdate, setFoundUpdate] = useState<UpdateInfo | null>(null);
  const present = useRef(isPresent);
  present.current = isPresent;
  const mounted = useRef(false);
  const request = useRef<symbol | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current = null;
      if (statusTimer.current !== null) clearTimeout(statusTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!isPresent) {
      request.current = null;
      setPending(null);
    }
  }, [isPresent]);

  const clearStatusTimer = () => {
    if (statusTimer.current === null) return;
    clearTimeout(statusTimer.current);
    statusTimer.current = null;
  };
  const showTemporaryStatus = (message: string) => {
    clearStatusTimer();
    setUpdateStatus(message);
    statusTimer.current = setTimeout(() => {
      statusTimer.current = null;
      setUpdateStatus(null);
    }, 4000);
  };

  const run = async (action: UpdateAction) => {
    if (!mounted.current || !present.current || request.current !== null) return;
    if (action === "version") {
      if (!onShowUpdate) return;
      if (foundUpdate) {
        onShowUpdate(foundUpdate);
        return;
      }
    }
    const token = Symbol(action);
    request.current = token;
    setPending(action);
    const canPublish = () => mounted.current && present.current && request.current === token;
    if (action === "check") {
      clearStatusTimer();
      setUpdateStatus(null);
      setFoundUpdate(null);
    }

    try {
      const info = await invoke<UpdateInfo>("check_for_updates");
      if (!canPublish()) return;
      setFoundUpdate(info);
      if (action === "version") onShowUpdate?.(info);
      else if (info.has_update) {
        setUpdateStatus(messages.updateFound(info.latest_version.replace(/^[vV]/, "")));
        onShowUpdate?.(info);
      } else {
        showTemporaryStatus(messages.upToDate);
      }
    } catch (error) {
      if (!canPublish()) return;
      if (action === "check") {
        console.error("Failed to check for updates:", error);
        showTemporaryStatus(messages.checkFailed);
      } else {
        console.warn("Failed to fetch release notes from network; using offline fallback:", error);
        const info: UpdateInfo = {
          current_version: appVersion,
          latest_version: `v${appVersion}`,
          has_update: false,
          release_notes: messages.fallbackReleaseNotes(appVersion),
          download_url: "",
          asset_name: "",
          published_at: "",
          release_url: `https://github.com/Menely/L-MPV/releases/tag/v${appVersion}`,
        };
        setFoundUpdate(info);
        onShowUpdate?.(info);
      }
    } finally {
      if (request.current === token) {
        request.current = null;
        setPending(null);
      }
    }
  };

  return {
    isCheckingUpdate: pending === "check",
    isLoadingVersionInfo: pending === "version",
    updateStatus,
    foundUpdate,
    handleCheckForUpdates: () => run("check"),
    handleShowVersionInfo: () => run("version"),
  };
}
