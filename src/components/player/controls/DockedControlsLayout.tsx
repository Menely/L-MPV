import React from "react";
import type { ControlsLayoutProps } from "./types";
import { ModernControlsLayout } from "./ModernControlsLayout";

/**
 * Modular control bar view for the "Classic" (Docked) style:
 * - Monolithic bar docked to the bottom edge of the window
 * - Full-width interface without outer floating margins
 */
export const DockedControlsLayout: React.FC<ControlsLayoutProps> = (props) => {
  return <ModernControlsLayout {...props} />;
};

