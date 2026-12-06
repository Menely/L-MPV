import React from "react";
import type { VisualizerConfig } from "../AudioVisualizer";
import type { TimeDisplayPosition } from "../../../utils/timePositionUtils";
import type { TimeFormatMode } from "../../../utils/timeFormatUtils";
import type { MediaInfo } from "../../../contexts/PlayerStateContext";
import type { ControlBarStyle } from "../../../theme/controlBarStyle";

/**
 * Shared props for control bar style layout components.
 */
export interface ControlsLayoutProps {
  /** Active control bar style ("Capsule", "Modern", "Classic"). */
  controlBarStyle?: ControlBarStyle;
  /** Ref to root bar element for measurements and positioning. */
  controlsPillRef: React.RefObject<HTMLDivElement | null>;
  /** Whether the cursor is hovering over the control bar. */
  isControlsHovered: boolean;
  /** Pointer enter handler for the control bar zone. */
  onPointerEnter: () => void;
  /** Pointer leave handler for the control bar zone. */
  onPointerLeave: () => void;
  /** Audio visualizer configuration. */
  visualizerConfig: VisualizerConfig;
  /** Time display placement. */
  timePosition: TimeDisplayPosition;
  /** Time display format. */
  timeFormat: TimeFormatMode;
  /** Metadata for the current media file. */
  mediaInfo: MediaInfo | null;
  /** Toggle time display format. */
  onCycleTimeFormat: () => void;
  /** Renders track selection popovers. */
  renderTrackPopovers: () => React.ReactNode;
  /** Renders audio visualizer above the timeline. */
  renderAudioVisualizerAbove: () => React.ReactNode;
  /** Renders floating time badge above the timeline center. */
  renderFloatingCenterTime: () => React.ReactNode;
  /** Renders timeline row (for styles with an embedded timeline). */
  renderTimelineRow: () => React.ReactNode;
  /** Renders track buttons (audio, subtitles). */
  renderTrackButtons: () => React.ReactNode;
  /** Renders volume control. */
  renderVolumeSlider: () => React.ReactNode;
  /** Renders playback/seek transport buttons. */
  renderTransportButtons: () => React.ReactNode;
  /** Renders utility bar buttons (in user-configured order). */
  renderUtilityButtons: (options?: { excludeFullscreen?: boolean }) => React.ReactNode;
  /** Renders utility island cards for "Capsule" style per user layout. */
  renderUtilityIslands?: (toolbarRightTimeNode?: React.ReactNode) => React.ReactNode;
  /** Renders playback speed button (shown when speed != 1.0). */
  renderSpeedButton?: () => React.ReactNode;
  /** Renders standalone fullscreen button. */
  renderFullscreenButton?: () => React.ReactNode;
  /** Whether the heatmap strip is hovered. */
  isStripHovered?: boolean;
  /** Heatmap strip hover state change handler. */
  setIsStripHovered?: (hovered: boolean) => void;
  /** Whether the player is in fullscreen mode. */
  isFullscreen?: boolean;
}

