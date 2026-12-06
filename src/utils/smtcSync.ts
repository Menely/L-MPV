import { invoke } from "@tauri-apps/api/core";
import type {
  MediaMetadataInfo,
  SmtcPlaybackPayload,
  SmtcTrackPayload,
} from "../types/metadata";

/**
 * Identifier of the latest sync session to guard against request races.
 */
let lastSyncRequestId = 0;

/**
 * Extracts media file metadata via Lofty and passes it to Windows SMTC.
 */
export async function syncMediaMetadataToSmtc(
  filePath: string,
  duration?: number,
  fallbackTitle?: string,
): Promise<MediaMetadataInfo | null> {
  if (!filePath || filePath.trim().length === 0) {
    await clearSmtc();
    return null;
  }

  const requestId = ++lastSyncRequestId;

  try {
    const meta = await invoke<MediaMetadataInfo>("get_media_metadata", {
      path: filePath,
      includeCover: true,
    });

    if (requestId !== lastSyncRequestId) {
      return null;
    }

    // Determine display title
    const title =
      meta.title?.trim() ||
      fallbackTitle?.trim() ||
      extractFileNameFromPath(filePath);

    const payload: SmtcTrackPayload = {
      title,
      artist: meta.artist?.trim() || undefined,
      album: meta.album?.trim() || undefined,
      duration_sec: meta.duration_sec || (duration && duration > 0 ? duration : undefined),
      cover_data_url: meta.cover_data_url,
    };

    await invoke("update_smtc_track", { payload });
    return meta;
  } catch (err) {
    if (requestId === lastSyncRequestId) {
      // On tag parse error, update SMTC with at least the filename
      const fallbackPayload: SmtcTrackPayload = {
        title: fallbackTitle?.trim() || extractFileNameFromPath(filePath),
        duration_sec: duration && duration > 0 ? duration : undefined,
      };
      await invoke("update_smtc_track", { payload: fallbackPayload }).catch(() => {});
    }
    return null;
  }
}

/**
 * Synchronizes current playback state (Play/Pause/Seek) with Windows SMTC.
 */
export async function syncPlaybackStateToSmtc(
  isPlaying: boolean,
  positionSec?: number,
): Promise<void> {
  try {
    const payload: SmtcPlaybackPayload = {
      is_playing: isPlaying,
      position_sec: positionSec !== undefined && positionSec >= 0 ? positionSec : undefined,
    };
    await invoke("update_smtc_playback", { payload });
  } catch {
    // Ignore errors when no window is active or in background mode
  }
}

/**
 * Clears the system SMTC overlay when stopping playback or closing a file.
 */
export async function clearSmtc(): Promise<void> {
  try {
    await invoke("clear_smtc");
  } catch {
    // Ignore errors
  }
}

/**
 * Helper to extract the filename without extension from a path.
 */
function extractFileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const fileNameWithExt = normalized.split("/").pop() || path;
  const dotIndex = fileNameWithExt.lastIndexOf(".");
  return dotIndex > 0 ? fileNameWithExt.substring(0, dotIndex) : fileNameWithExt;
}
