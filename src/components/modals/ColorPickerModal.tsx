import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { Palette, X } from "lucide-react";
import { hslToRgb, rgbToHex, hexToRgb, rgbToHsl } from "../../theme/colors";
import { useTranslation } from "../../i18n/LanguageContext";
import { useSurfaceDismiss } from "../motion/useSurfaceDismiss";
import { MotionSurface } from "../motion/MotionSurface";
import { getSavedControlBarStyle, ControlBarStyle } from "../../theme/controlBarStyle";
import {
  ColorPickerModalProps,
  ColorWheel,
  BrightnessSlider,
  PresetsRow,
  ValuesCard,
  ActionButtons,
} from "./color-picker";

export type { ColorPickerModalProps };

/**
 * Modular L-MPV ColorPicker modal window.
 * Supports styles: "Modern", "Classic", and island "Capsule".
 */
export const ColorPickerModal: React.FC<ColorPickerModalProps> = ({
  initialColor = "#7fc7ff",
  onSelectColor,
  onClose,
}) => {
  const { dict } = useTranslation();

  // Track current player appearance style
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() => getSavedControlBarStyle());

  useEffect(() => {
    const handleStyleChange = () => {
      setControlBarStyle(getSavedControlBarStyle());
    };
    window.addEventListener("l-mpv-settings-changed", handleStyleChange);
    window.addEventListener("storage", handleStyleChange);
    return () => {
      window.removeEventListener("l-mpv-settings-changed", handleStyleChange);
      window.removeEventListener("storage", handleStyleChange);
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";
  const isModern = controlBarStyle === "modern";

  // Normalized initial color
  const normalizedInitial = useMemo(() => {
    const parsed = hexToRgb(initialColor);
    return parsed ? rgbToHex(parsed.r, parsed.g, parsed.b).toUpperCase() : "#7FC7FF";
  }, [initialColor]);

  const initRgb = useMemo(() => hexToRgb(normalizedInitial) || { r: 127, g: 199, b: 255 }, [normalizedInitial]);
  const initHsl = useMemo(() => rgbToHsl(initRgb.r, initRgb.g, initRgb.b), [initRgb]);

  // HSL color components and exact HEX (prevents RGB <-> HSL rounding drift on input)
  const [hue, setHue] = useState<number>(initHsl.h);
  const [saturation, setSaturation] = useState<number>(initHsl.s);
  const [lightness, setLightness] = useState<number>(initHsl.l);
  const [exactHex, setExactHex] = useState<string | null>(normalizedInitial);

  // Input field values
  const [hexInput, setHexInput] = useState<string>(normalizedInitial.replace(/^#/, ""));
  const [rInput, setRInput] = useState<number>(initRgb.r);
  const [gInput, setGInput] = useState<number>(initRgb.g);
  const [bInput, setBInput] = useState<number>(initRgb.b);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const { isPresent, handleClose } = useSurfaceDismiss({
    onClose,
    closeOnEscape: true,
  });

  // Focus management on mount and unmount
  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const dialog = dialogRef.current;
    const focusFrame = requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => {
      cancelAnimationFrame(focusFrame);
      const focused = document.activeElement;
      if (focused === document.body || (focused && dialog?.contains(focused))) {
        returnFocusRef.current?.focus({ preventScroll: true });
      }
    };
  }, []);

  // Focus Trap
  useEffect(() => {
    if (!isPresent) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPresent]);

  // Current computed color
  const currentRgb = useMemo(() => {
    if (exactHex) {
      const parsed = hexToRgb(exactHex);
      if (parsed) return parsed;
    }
    return hslToRgb(hue, saturation, lightness);
  }, [exactHex, hue, saturation, lightness]);

  const currentHex = useMemo(
    () => (exactHex || rgbToHex(currentRgb.r, currentRgb.g, currentRgb.b)).toUpperCase(),
    [exactHex, currentRgb]
  );

  // Mid-spectrum color for the brightness slider
  const sliderMidHex = useMemo(() => {
    const mid = hslToRgb(hue, saturation, 50);
    return rgbToHex(mid.r, mid.g, mid.b);
  }, [hue, saturation]);

  // Sync input fields when color changes
  useEffect(() => {
    setHexInput(currentHex.replace(/^#/, ""));
    setRInput(currentRgb.r);
    setGInput(currentRgb.g);
    setBInput(currentRgb.b);
  }, [currentHex, currentRgb]);

  // Change handlers
  const handleWheelChange = useCallback((newHue: number, newSat: number) => {
    setExactHex(null);
    setHue(newHue);
    setSaturation(newSat);
  }, []);

  const handleBrightnessChange = useCallback((newLight: number) => {
    setExactHex(null);
    setLightness(newLight);
  }, []);

  const handlePresetSelect = useCallback((presetHex: string) => {
    const rgb = hexToRgb(presetHex);
    if (rgb) {
      const normalized = rgbToHex(rgb.r, rgb.g, rgb.b).toUpperCase();
      const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      setExactHex(normalized);
      setHue(hsl.h);
      setSaturation(hsl.s);
      setLightness(hsl.l);
    }
  }, []);

  const handleRevertToInitial = useCallback(() => {
    handlePresetSelect(normalizedInitial);
  }, [handlePresetSelect, normalizedInitial]);

  const handleHexChange = useCallback((val: string) => {
    const clean = val.replace(/[^0-9A-Fa-f]/g, "").slice(0, 6).toUpperCase();
    setHexInput(clean);
    if (clean.length === 6) {
      const rgb = hexToRgb("#" + clean);
      if (rgb) {
        const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
        setExactHex("#" + clean);
        setHue(hsl.h);
        setSaturation(hsl.s);
        setLightness(hsl.l);
      }
    }
  }, []);

  const handleHexBlur = useCallback(() => {
    if (hexInput.length === 3) {
      const expanded = hexInput.split("").map((c) => c + c).join("").toUpperCase();
      const rgb = hexToRgb("#" + expanded);
      if (rgb) {
        const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
        setExactHex("#" + expanded);
        setHue(hsl.h);
        setSaturation(hsl.s);
        setLightness(hsl.l);
        setHexInput(expanded);
        return;
      }
    }
    if (hexInput.length !== 6) {
      setHexInput(currentHex.replace(/^#/, ""));
    }
  }, [hexInput, currentHex]);

  const handleRgbChange = useCallback((r: number, g: number, b: number) => {
    const normalized = rgbToHex(r, g, b).toUpperCase();
    const hsl = rgbToHsl(r, g, b);
    setExactHex(normalized);
    setRInput(r);
    setGInput(g);
    setBInput(b);
    setHue(hsl.h);
    setSaturation(hsl.s);
    setLightness(hsl.l);
  }, []);

  const handleConfirm = useCallback(() => {
    onSelectColor(currentHex);
    handleClose();
  }, [onSelectColor, currentHex, handleClose]);

  const controlsContent = (
    <>
      <PresetsRow currentHex={currentHex} onSelectPreset={handlePresetSelect} />
      <ColorWheel
        hue={hue}
        saturation={saturation}
        currentHex={currentHex}
        onChange={handleWheelChange}
      />
      <BrightnessSlider
        lightness={lightness}
        sliderMidHex={sliderMidHex}
        label={dict.settings.appearance.colorScheme.brightness}
        onChange={handleBrightnessChange}
      />
      <ValuesCard
        currentHex={currentHex}
        initialHex={normalizedInitial}
        hexInput={hexInput}
        rInput={rInput}
        gInput={gInput}
        bInput={bInput}
        onRevertToInitial={handleRevertToInitial}
        onHexChange={handleHexChange}
        onHexBlur={handleHexBlur}
        onRgbChange={handleRgbChange}
        onConfirm={handleConfirm}
      />
    </>
  );

  const actionsContent = (
    <ActionButtons
      cancelLabel={dict.settings.appearance.colorScheme.cancel}
      addLabel={dict.settings.appearance.colorScheme.add}
      onCancel={handleClose}
      onConfirm={handleConfirm}
    />
  );

  return createPortal(
    <MotionSurface
      kind="settingsBackdrop"
      className="modal-overlay color-picker-overlay"
      onClick={(e) => {
        e.stopPropagation();
        handleClose();
      }}
    >
      {isCapsule ? (
        /* ─── ADAPTIVE "CAPSULE" MODE (Island cards) ─── */
        <MotionSurface
          kind="dialog"
          glslTracked={false}
          ref={dialogRef}
          className="modal color-picker-modal color-picker-modal--capsule"
          role="dialog"
          aria-modal="true"
          aria-label={dict.settings.appearance.colorScheme.colorPickerTitle}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top row of islands: Title and close button */}
          <div className="color-picker-capsule-header">
            <div data-lg-webview="popup" className="color-picker-card color-picker-capsule-card--header">
              <Palette size={16} className="t-accent" style={{ flexShrink: 0 }} />
              <span className="color-picker-capsule-title">
                {dict.settings.appearance.colorScheme.colorPickerTitle}
              </span>
            </div>
            <div data-lg-webview="popup" className="color-picker-card color-picker-capsule-card--close">
              <button
                ref={closeButtonRef}
                type="button"
                onClick={handleClose}
                className="island-action"
                aria-label={dict.settings.appearance.colorScheme.colorPickerClose}
              >
                <X size={16} strokeWidth={2.4} />
              </button>
            </div>
          </div>

          {/* Center island: Color picker controls */}
          <div data-lg-webview="popup" className="color-picker-card color-picker-capsule-card--body">
            {controlsContent}
          </div>

          {/* Bottom island: Symmetric action buttons */}
          <div data-lg-webview="popup" className="color-picker-card color-picker-capsule-card--footer">
            {actionsContent}
          </div>
        </MotionSurface>
      ) : (
        /* ─── ADAPTIVE "MODERN" AND "CLASSIC" MODES ─── */
        <MotionSurface
          kind="dialog"
          glslTracked={false}
          ref={dialogRef}
          data-lg-webview="popup" className={`modal color-picker-modal ${
            isModern ? "color-picker-modal--modern" : "color-picker-modal--docked"
          }`}
          role="dialog"
          aria-modal="true"
          aria-label={dict.settings.appearance.colorScheme.colorPickerTitle}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal header */}
          <div className="modal__header">
            <div className="row-center row-gap-3">
              <Palette size={16} className="t-accent" />
              <span className="modal__title" style={{ fontSize: "var(--fs-base)" }}>
                {dict.settings.appearance.colorScheme.colorPickerTitle}
              </span>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={handleClose}
              className="modal__close"
              aria-label={dict.settings.appearance.colorScheme.colorPickerClose}
            >
              <X size={16} strokeWidth={2.4} />
            </button>
          </div>

          {/* Modal body */}
          <div className="modal__body">
            {controlsContent}
          </div>

          {/* Modal footer */}
          <div className="color-picker-modal__footer">
            {actionsContent}
          </div>
        </MotionSurface>
      )}
    </MotionSurface>,
    document.querySelector<HTMLElement>(".app-container") || document.body,
  );
};
