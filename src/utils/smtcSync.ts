import { invoke } from "@tauri-apps/api/core";
import type {
  MediaMetadataInfo,
  SmtcPlaybackPayload,
  SmtcTrackPayload,
} from "../types/metadata";

/**
 * Идентификатор последней сессии синхронизации для защиты от гонок запросов.
 */
let lastSyncRequestId = 0;

/**
 * Извлекает метаданные медиафайла через Lofty и передает их в Windows SMTC.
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

    // Определяем отображаемый заголовок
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
      // При ошибке разбора тегов обновляем SMTC хотя бы с именем файла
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
 * Синхронизирует текущее состояние воспроизведения (Play/Pause/Seek) с Windows SMTC.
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
    // Игнорируем ошибки при отсутствии активного окна или фоновом режиме
  }
}

/**
 * Очищает системный оверлей SMTC при остановке воспроизведения или закрытии файла.
 */
export async function clearSmtc(): Promise<void> {
  try {
    await invoke("clear_smtc");
  } catch {
    // Игнорируем ошибки
  }
}

/**
 * Вспомогательная функция для извлечения имени файла из пути без расширения.
 */
function extractFileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const fileNameWithExt = normalized.split("/").pop() || path;
  const dotIndex = fileNameWithExt.lastIndexOf(".");
  return dotIndex > 0 ? fileNameWithExt.substring(0, dotIndex) : fileNameWithExt;
}
