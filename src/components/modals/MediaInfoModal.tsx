import { MediaInfoOverlay, MediaInfoOverlayProps } from "./media-info-overlay";

/**
 * Popup window with detailed media file info (opened by pressing the I key).
 * Fully delegates rendering to the modular MediaInfoOverlay component.
 */
export const MediaInfoModal = MediaInfoOverlay;
export default MediaInfoModal;
export type { MediaInfoOverlayProps as MediaInfoModalProps };
