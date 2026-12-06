import React from "react";

export interface PlayingEqualizerBarsProps {
  /** Active playback flag (true = animating, false = paused). */
  playing?: boolean;
  /** Container side size in pixels. Default 14. */
  size?: number;
  /** Optional extra CSS classes. */
  className?: string;
}

/**
 * Animated active-playback indicator made of three vertical bars (equalizer).
 * Animation runs on the hardware CSS GPU compositor (bottom-anchored scaleY),
 * guaranteeing smooth 60/120/144 fps, independence from the LazyMotion JS bundle, and clean pausing.
 * Root element is `<i>` with fixed flex: 0 0 auto to avoid stretching
 * by `> span` selectors in list flex containers (explorer, playlist).
 */
export const PlayingEqualizerBars: React.FC<PlayingEqualizerBarsProps> = React.memo(({
  playing = true,
  size = 14,
  className,
}) => {
  return (
    <i
      aria-hidden="true"
      className={`playing-equalizer-bars ${playing ? "playing-equalizer-bars--playing" : "playing-equalizer-bars--paused"} ${className || ""}`.trim()}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        flex: "0 0 auto",
      }}
    >
      <span className="playing-equalizer-bars__bar playing-equalizer-bars__bar--1" />
      <span className="playing-equalizer-bars__bar playing-equalizer-bars__bar--2" />
      <span className="playing-equalizer-bars__bar playing-equalizer-bars__bar--3" />
    </i>
  );
});

PlayingEqualizerBars.displayName = "PlayingEqualizerBars";
