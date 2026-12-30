import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import type { ControlsLayoutProps } from "./types";
import { Timeline } from "../Timeline";
import { TimeDisplay } from "../TimeDisplay";
import { WaveformActivityStrip } from "../heatmap";
import { AudioVisualizer } from "../AudioVisualizer";
import { useTranslation } from "../../../i18n/LanguageContext";

/**
 * Modular control bar view for the "Capsule" style:
 * - Floating timeline bar in a separate card
 * - Detached time display in a standalone floating button island
 * - Strictly equal width for the top timeline row and bottom card row
 * - Law of proximity (grouping by spacing):
 *   * Left station: tracks + volume + visualizer (inner gap: 6px, aligned left)
 *   * Center station: transport (strictly centered on timeline at 50% width)
 *   * Right station: utilities + fullscreen (inner gap: 6px, aligned right)
 *   * Airy gaps between stations let the UI breathe and separate functions
 */
export const CapsuleControlsLayout: React.FC<ControlsLayoutProps> = ({
  controlsPillRef,
  isControlsHovered,
  onPointerEnter,
  onPointerLeave,
  visualizerConfig,
  timePosition,
  timeFormat,
  mediaInfo,
  onCycleTimeFormat,
  renderTrackPopovers,
  renderAudioVisualizerAbove,
  renderFloatingCenterTime,
  renderTrackButtons,
  renderVolumeSlider,
  renderTransportButtons,
  renderUtilityButtons,
  renderUtilityIslands,
  renderSpeedButton,
  renderFullscreenButton,
  isStripHovered = false,
  setIsStripHovered,
  isFullscreen = false,
}) => {
  const { dict } = useTranslation();
  const speedButtonNode = renderSpeedButton?.();
  const fullscreenButtonNode = renderFullscreenButton?.();
  const toolbarRightTimeNode =
    timePosition === "toolbar_right" ? (
      <TimeDisplay
        className="time-display--toolbar"
        timeFormat={timeFormat}
        onCycleFormat={onCycleTimeFormat}
        speed={mediaInfo?.speed}
      />
    ) : null;

  return (
    <div
      ref={controlsPillRef}
      data-lg-anchor="controls-layout" className={`player-controls player-controls--capsule ${
        isFullscreen ? "player-controls--fullscreen" : ""
      } ${
        visualizerConfig.enabled && visualizerConfig.placement === "above_timeline"
          ? "player-controls--has-visualizer-above"
          : ""
      }`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {renderTrackPopovers()}

      {/* Top row: floating timeline and standalone time button card */}
      <div className="controls-timeline-wrap">
        {timePosition === "timeline_left" && (
          <button
            type="button"
            {...glassSurface("bar-time", { motion: "none" })} className="controls-island controls-island--time"
            onClick={onCycleTimeFormat}
            title={dict.controls.timeFormatHint}
            aria-label={dict.controls.timeFormatHint}
          >
            <TimeDisplay
              timeFormat={timeFormat}
              onCycleFormat={onCycleTimeFormat}
              speed={mediaInfo?.speed}
              isInteractive={false}
            />
          </button>
        )}

        <div {...glassSurface("bar-timeline", { motion: "none" })} className="controls-island controls-island--timeline">
          {renderAudioVisualizerAbove()}
          {renderFloatingCenterTime()}
          <div className="timeline-col timeline-col--capsule">
            <WaveformActivityStrip
              isTimelineHovered={isControlsHovered || isStripHovered}
              onHoverChange={setIsStripHovered}
            />
            <Timeline />
          </div>
        </div>

        {timePosition === "timeline_right" && (
          <button
            type="button"
            {...glassSurface("bar-time", { motion: "none" })} className="controls-island controls-island--time"
            onClick={onCycleTimeFormat}
            title={dict.controls.timeFormatHint}
            aria-label={dict.controls.timeFormatHint}
          >
            <TimeDisplay
              timeFormat={timeFormat}
              onCycleFormat={onCycleTimeFormat}
              speed={mediaInfo?.speed}
              isInteractive={false}
            />
          </button>
        )}
        {timePosition === "volume_right" && (
          <button
            type="button"
            {...glassSurface("bar-time", { motion: "none" })} className="controls-island controls-island--time controls-island--compact-time"
            onClick={onCycleTimeFormat}
            title={dict.controls.timeFormatHint}
            aria-label={dict.controls.timeFormatHint}
          >
            <TimeDisplay timeFormat={timeFormat} onCycleFormat={onCycleTimeFormat}
              speed={mediaInfo?.speed} isInteractive={false} />
          </button>
        )}
      </div>

      {/* Bottom row: 3 stations on grid (1fr auto 1fr) aligned to timeline edges */}
      <div {...glassSurface("bar-capsule")} className="controls-islands-row">
        {/* Left station: independent floating volume and track islands (aligned left) */}
        <div className="controls-group controls-group--left">
          {/* Island 1: Audio tracks and subtitles */}
          <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--tracks">
            {renderTrackButtons()}
          </div>

          {/* Island 2: Sound (volume) */}
          <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--volume">
            {renderVolumeSlider()}
            {timePosition === "volume_right" && (
              <TimeDisplay
                className="time-display--toolbar"
                timeFormat={timeFormat}
                onCycleFormat={onCycleTimeFormat}
                speed={mediaInfo?.speed}
              />
            )}
          </div>

          {/* Island 3: Audio visualizer (only when enabled and in toolbar mode) */}
          {visualizerConfig.enabled && visualizerConfig.placement === "toolbar" && (
            <div data-lg-warmup="true" className="controls-island controls-island--visualizer">
              <AudioVisualizer placement="toolbar" />
            </div>
          )}
        </div>

        {/* Center station: Transport control buttons (strictly centered on timeline) */}
        <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--transport">
          {renderTransportButtons()}
        </div>

        {/* Right station: utility actions and fullscreen (aligned right) */}
        <div className="controls-group controls-group--right">
          {renderUtilityIslands ? (
            renderUtilityIslands(toolbarRightTimeNode)
          ) : (
            <>
              {speedButtonNode && (
                <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--speed">
                  {speedButtonNode}
                </div>
              )}
              <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--utilities">
                {toolbarRightTimeNode}
                {renderUtilityButtons({ excludeFullscreen: true })}
              </div>
              {fullscreenButtonNode && (
                <div {...glassSurface("bar-button", { motion: "none" })} className="controls-island controls-island--fullscreen">
                  {fullscreenButtonNode}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

