import React from "react";

export interface PlayingEqualizerBarsProps {
  /** Флаг активного воспроизведения (true = анимируется, false = пауза). */
  playing?: boolean;
  /** Размер стороны контейнера в пикселях. По умолчанию 14. */
  size?: number;
  /** Дополнительные CSS-классы. */
  className?: string;
}

/**
 * Анимированный индикатор активного воспроизведения из трёх вертикальных столбиков (эквалайзер).
 * Анимация реализована на аппаратном CSS GPU-композиторе (scaleY с привязкой к низу),
 * что гарантирует плавные 60/120/144 fps, независимость от JS-бандла LazyMotion и корректную паузу.
 * Корневой элемент — <i> с жесткой фиксацией flex: 0 0 auto во избежание растягивания
 * селекторами > span в flex-контейнерах списков (проводник, плейлист).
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
