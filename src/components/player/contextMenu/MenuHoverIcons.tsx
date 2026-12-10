import type { ReactNode } from "react";

interface MenuSvgProps {
  variant: string;
  children: ReactNode;
}

function MenuSvg({ variant, children }: MenuSvgProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      className={`cmenu-icon cmenu-icon--${variant}`}
      style={{ overflow: "visible" }}
    >
      {children}
    </svg>
  );
}

/** Folder icon that smoothly morphs its front flap open without overlapping walls. */
export function MenuFolderIcon() {
  return (
    <MenuSvg variant="folder">
      <path
        className="cmenu-icon__path cmenu-icon__path--folder-back"
        d="M 2 9.5 L 2 5 Q 2 3 4 3 L 7.9 3 Q 9.1 3 9.9 4.1 L 11.2 6 L 18 6 Q 20 6 20 8 L 20 10"
      />
      <path
        className="cmenu-icon__path cmenu-icon__path--folder-front"
        d="M 2 10 L 18.6 10 Q 20 10 20 11.4 L 20 18 Q 20 19.8 18.2 19.8 L 3.8 19.8 Q 2 19.8 2 18 Z"
      />
    </MenuSvg>
  );
}

/** Open chapters book whose covers spread cleanly around the lower spine hinge on hover. */
export function MenuBookIcon() {
  return (
    <MenuSvg variant="book">
      <path d="M 12 7 V 20.5" />
      <path
        className="cmenu-icon__part cmenu-icon__part--book-left"
        d="M 12 7 C 9.8 5.2 6.4 4.8 3.6 5.3 A 1 1 0 0 0 2.8 6.3 V 18.4 A 1 1 0 0 0 3.8 19.4 C 6.6 18.9 9.8 19.3 12 20.5"
      />
      <path
        className="cmenu-icon__part cmenu-icon__part--book-right"
        d="M 12 7 C 14.2 5.2 17.6 4.8 20.4 5.3 A 1 1 0 0 1 21.2 6.3 V 18.4 A 1 1 0 0 1 20.2 19.4 C 17.4 18.9 14.2 19.3 12 20.5"
      />
    </MenuSvg>
  );
}

/** Trash icon whose lid hinges open gently when hovered. */
export function MenuTrashIcon() {
  return (
    <MenuSvg variant="trash">
      <g className="cmenu-icon__part cmenu-icon__part--lid">
        <path d="M3 6h18" />
        <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </g>
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </MenuSvg>
  );
}

/**
 * Audio tracks equalizer matching `AudioLinesMorphIcon` in player controls:
 * staggered CSS path interpolation across all 6 bars (`x = 2..22`).
 */
export function MenuAudioLinesIcon() {
  return (
    <MenuSvg variant="audio">
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--1" d="M 2 10 L 2 13" />
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--2" d="M 6 6 L 6 17" />
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--3" d="M 10 3 L 10 21" />
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--4" d="M 14 8 L 14 15" />
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--5" d="M 18 5 L 18 18" />
      <path className="cmenu-icon__audio-bar cmenu-icon__audio-bar--6" d="M 22 10 L 22 13" />
    </MenuSvg>
  );
}

/** Subtitles frame icon whose caption lines expand cleanly like `SubtitlesMorphIcon`. */
export function MenuSubtitlesIcon() {
  return (
    <MenuSvg variant="subtitles">
      <rect width="18" height="14" x="3" y="5" rx="2" ry="2" />
      <path className="cmenu-icon__sub cmenu-icon__sub--1" d="M 7.5 11.2 L 10.2 11.2" />
      <path className="cmenu-icon__sub cmenu-icon__sub--2" d="M 13.8 11.2 L 16.5 11.2" />
      <path className="cmenu-icon__sub cmenu-icon__sub--3" d="M 7.5 15 L 12.5 15" />
      <path className="cmenu-icon__sub cmenu-icon__sub--4" d="M 15.4 15 L 16.5 15" />
    </MenuSvg>
  );
}

/** Sparkles icon whose main star turns slightly and secondary stars bloom cleanly. */
export function MenuSparklesIcon() {
  return (
    <MenuSvg variant="sparkles">
      <path
        className="cmenu-icon__part cmenu-icon__part--star-main"
        d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
      />
      <g className="cmenu-icon__part cmenu-icon__part--star-mini">
        <path d="M20 2v4" />
        <path d="M22 4h-4" />
      </g>
      <circle className="cmenu-icon__part cmenu-icon__part--star-dot" cx="4" cy="20" r="2" />
    </MenuSvg>
  );
}

/** CPU chip icon whose inner AI core expands cleanly inside the outer frame. */
export function MenuCpuIcon() {
  return (
    <MenuSvg variant="cpu">
      <path d="M12 20v2" />
      <path d="M12 2v2" />
      <path d="M17 20v2" />
      <path d="M17 2v2" />
      <path d="M2 12h2" />
      <path d="M2 17h2" />
      <path d="M2 7h2" />
      <path d="M20 12h2" />
      <path d="M20 17h2" />
      <path d="M20 7h2" />
      <path d="M7 20v2" />
      <path d="M7 2v2" />
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <rect className="cmenu-icon__part cmenu-icon__part--core" x="8" y="8" width="8" height="8" rx="1" />
    </MenuSvg>
  );
}

/** Pushpin icon tilted slightly at rest that straightens upright to pin on hover. */
export function MenuPinIcon() {
  return (
    <MenuSvg variant="pin">
      <g className="cmenu-icon__part cmenu-icon__part--pin">
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
      </g>
    </MenuSvg>
  );
}

/** Camera icon whose shutter body recoils cleanly and lens aperture focuses on hover. */
export function MenuCameraIcon() {
  return (
    <MenuSvg variant="camera">
      <path
        className="cmenu-icon__part cmenu-icon__part--cam-body"
        d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"
      />
      <circle className="cmenu-icon__part cmenu-icon__part--cam-lens" cx="12" cy="13" r="3" />
    </MenuSvg>
  );
}

/** Document icon whose lines extend cleanly inside the page contour with uniform caps. */
export function MenuFileTextIcon() {
  return (
    <MenuSvg variant="doc">
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path className="cmenu-icon__doc-line cmenu-icon__doc-line--1" d="M 8 9 L 10 9" />
      <path className="cmenu-icon__doc-line cmenu-icon__doc-line--2" d="M 8 13 L 16 13" />
      <path className="cmenu-icon__doc-line cmenu-icon__doc-line--3" d="M 8 17 L 13 17" />
    </MenuSvg>
  );
}

/** Sliders icon using CSS path coordinates so rail linecaps stay round without stretching. */
export function MenuSlidersIcon() {
  return (
    <MenuSvg variant="sliders">
      <path className="cmenu-icon__slider cmenu-icon__slider--r1-left" d="M 3 5 L 10 5" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r1-tick" d="M 14 3 L 14 7" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r1-right" d="M 14 5 L 21 5" />

      <path className="cmenu-icon__slider cmenu-icon__slider--r2-left" d="M 3 12 L 8 12" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r2-tick" d="M 8 10 L 8 14" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r2-right" d="M 12 12 L 21 12" />

      <path className="cmenu-icon__slider cmenu-icon__slider--r3-left" d="M 3 19 L 12 19" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r3-tick" d="M 16 17 L 16 21" />
      <path className="cmenu-icon__slider cmenu-icon__slider--r3-right" d="M 16 19 L 21 19" />
    </MenuSvg>
  );
}

/** Clock icon whose hour and minute hands advance smoothly on hover. */
export function MenuClockIcon() {
  return (
    <MenuSvg variant="clock">
      <circle cx="12" cy="12" r="10" />
      <path className="cmenu-icon__part cmenu-icon__part--minute" d="M12 12V6" />
      <path className="cmenu-icon__part cmenu-icon__part--hour" d="M12 12l4 2" />
    </MenuSvg>
  );
}

/** Stopwatch icon whose crown clicks down and needle ticks forward on hover. */
export function MenuTimerIcon() {
  return (
    <MenuSvg variant="timer">
      <line className="cmenu-icon__part cmenu-icon__part--crown" x1="10" x2="14" y1="2" y2="2" />
      <circle cx="12" cy="14" r="8" />
      <line className="cmenu-icon__part cmenu-icon__part--needle" x1="12" x2="15" y1="14" y2="11" />
    </MenuSvg>
  );
}

/** Layout template icon whose lower panels reshape via CSS path coordinates with uniform strokes. */
export function MenuLayoutIcon() {
  return (
    <MenuSvg variant="layout">
      <rect width="18" height="7" x="3" y="3" rx="1" />
      <path
        className="cmenu-icon__path cmenu-icon__path--panel-l"
        d="M 3 15 Q 3 14 4 14 L 11 14 Q 12 14 12 15 L 12 20 Q 12 21 11 21 L 4 21 Q 3 21 3 20 Z"
      />
      <path
        className="cmenu-icon__path cmenu-icon__path--panel-r"
        d="M 16 15 Q 16 14 17 14 L 20 14 Q 21 14 21 15 L 21 20 Q 21 21 20 21 L 17 21 Q 16 21 16 20 Z"
      />
    </MenuSvg>
  );
}

/** Eye icon that performs a subtle blink on hover. */
export function MenuEyeIcon() {
  return (
    <MenuSvg variant="eye">
      <g className="cmenu-icon__part cmenu-icon__part--eye">
        <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
        <circle cx="12" cy="12" r="3" />
      </g>
    </MenuSvg>
  );
}
