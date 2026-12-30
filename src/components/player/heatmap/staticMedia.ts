/**
 * Static-media detection for the Activity Heatmap.
 *
 * A still picture opened in the player has a video track (so the video
 * bitrate source applies) but no timeline duration. Heatmap analysis cannot
 * produce a timeline for it, so the strip must stay hidden and no background
 * analysis may start.
 */

import type { MediaInfo } from "../../../contexts/PlayerStateContext";

/** Picture extensions classified as images by the explorer/importer. */
const STILL_IMAGE_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "webp", "bmp", "gif", "avif",
  "tif", "tiff", "heic", "heif", "exr", "jxl", "ico",
]);

function isRemotePath(path: string): boolean {
  return /^[a-z][a-z\d+.-]*:\/\//i.test(path);
}

/** Checks whether the path names a picture file regardless of probe state. */
export function isImageFilePath(path: string): boolean {
  const withoutQuery = isRemotePath(path) ? path.split(/[?#]/, 1)[0] : path;
  const normalized = withoutQuery.replace(/\\/g, "/");
  const name = normalized.slice(normalized.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return STILL_IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * Detects still/static media that must not show or analyse a heatmap.
 *
 * Requires zero timeline duration plus positive evidence of a picture:
 * - a known image extension (also covers the brief pre-probe window, so no
 *   FFmpeg job is started for an image at all), or
 * - a local file whose video output is already ready (`has_video` +
 *   `video_ready` + dimensions) while mpv still reports no duration.
 *
 * A normal video that is still loading has `video_ready === false` until its
 * demuxer is opened and the first frame gets dimensions; once it is ready a
 * real video reports duration > 0, so it never matches. Remote/streaming URLs
 * with unknown duration are excluded from the metadata fallback.
 */
export function isStaticImageMedia(
  mediaInfo: MediaInfo | null,
  stableDurationHint: number,
): boolean {
  if (!mediaInfo?.path || stableDurationHint > 0) return false;
  if (isImageFilePath(mediaInfo.path)) return true;
  if (isRemotePath(mediaInfo.path)) return false;
  return Boolean(
    mediaInfo.has_video &&
    mediaInfo.video_ready &&
    mediaInfo.width > 0 &&
    mediaInfo.height > 0
  );
}
