import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
import React from "react";
import type { ControlsLayoutProps } from "./types";
import { TimeDisplay } from "../TimeDisplay";
import { AudioVisualizer } from "../AudioVisualizer";

/**
 * Modular control bar view for the "Modern" style:
 * - Single floating pill
 * - Integrated top timeline
 * - Three-column bottom control row (tracks/volume, transport, utilities)
 */
export const ModernControlsLayout: React.FC<ControlsLayoutProps> = ({
  controlsPillRef,
  isControlsHovered: _isControlsHovered,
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
  renderTimelineRow,
  renderTrackButtons,
  renderVolumeSlider,
  renderTransportButtons,
  renderUtilityButtons,
  isFullscreen = false,
  controlBarStyle = "modern",
}) => {
  return (
    <div
      ref={controlsPillRef}
      data-lg-anchor="controls-layout" {...glassSurface(controlBarStyle === "docked" ? "bar-docked" : "bar-floating")} className={`player-controls player-controls--${controlBarStyle} ${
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
      {renderAudioVisualizerAbove()}
      {renderFloatingCenterTime()}
      {renderTimelineRow()}

      <div className="controls-row">
        <div className="controls-row__left">
          {renderTrackButtons()}
          {renderVolumeSlider()}
          {timePosition === "volume_right" && (
            <TimeDisplay
              className="time-display--toolbar"
              timeFormat={timeFormat}
              onCycleFormat={onCycleTimeFormat}
              speed={mediaInfo?.speed}
            />
          )}
          <AudioVisualizer placement="toolbar" />
        </div>

        <div className="controls-row__center">
          {renderTransportButtons()}
        </div>

        <div className="controls-row__right">
          {timePosition === "toolbar_right" && (
            <TimeDisplay
              className="time-display--toolbar"
              timeFormat={timeFormat}
              onCycleFormat={onCycleTimeFormat}
              speed={mediaInfo?.speed}
            />
          )}
          {renderUtilityButtons()}
        </div>
      </div>
    </div>
  );
};

