import { useState, useRef, useCallback, useEffect } from "react";
import {
  isFeatureMotionAllowed,
  getCloseTimeoutMs,
  type AnimationFeatureKey,
  type CloseKind,
} from "../utils/animationUtils";

export interface UseOverlayDismissOptions {
  /** Callback that actually unmounts/closes the overlay. */
  onClose: () => void;
  /** Optional overlay visibility flag for components kept mounted in the DOM. */
  isOpen?: boolean;
  /** Exit animation timing category from animationUtils. Defaults to "fast". */
  kind?: CloseKind;
  /** Whether to intercept Escape key to close. Defaults to true. */
  closeOnEscape?: boolean;
  /** Whether to block closing (e.g., during an active download or operation). */
  disabled?: boolean;
  /** Optional callback invoked when closing is initiated. */
  onBeforeClose?: () => void;
  /** Optional granular animation feature gate (defaults to `"surfaces"`). */
  feature?: AnimationFeatureKey;
}

export interface UseOverlayDismissReturn {
  /** Active exit animation flag (used for --closing CSS classes). */
  isClosing: boolean;
  /** Initiates smooth closing. */
  handleClose: () => void;
}

/**
 * Unified lifecycle hook for closing modals, drawers, and menus.
 *
 * Encapsulates:
 * 1. Checking the global animation flag (isMotionAllowed);
 * 2. Resolving exact exit animation timing from the shared registry (getCloseTimeoutMs);
 * 3. Re-entrancy protection (double-click guard) via isClosingRef;
 * 4. Blocking close when disabled = true (e.g., during update download);
 * 5. Re-syncing when reopened without unmounting (via isOpen);
 * 6. Automatic timer cleanup on unexpected unmount;
 * 7. Isolated Escape key capture with propagation stopped.
 */
export function useOverlayDismiss({
  onClose,
  isOpen,
  kind = "fast",
  closeOnEscape = true,
  disabled = false,
  onBeforeClose,
  feature = "surfaces",
}: UseOverlayDismissOptions): UseOverlayDismissReturn {
  const [isClosing, setIsClosing] = useState(false);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isOpen) {
      isClosingRef.current = false;
      setIsClosing(false);
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    }
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (disabled || isClosingRef.current) return;
    isClosingRef.current = true;
    setIsClosing(true);
    onBeforeClose?.();

    if (!isFeatureMotionAllowed(feature)) {
      setIsClosing(false);
      isClosingRef.current = false;
      onClose();
      return;
    }

    closeTimerRef.current = setTimeout(() => {
      setIsClosing(false);
      isClosingRef.current = false;
      closeTimerRef.current = null;
      onClose();
    }, getCloseTimeoutMs(kind));
  }, [disabled, feature, kind, onClose, onBeforeClose]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      isClosingRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!closeOnEscape || isOpen === false) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (disabled) return;
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [closeOnEscape, disabled, handleClose]);

  return { isClosing, handleClose };
}
