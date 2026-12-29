import { useAnimationPreferences } from "./useAnimationPreferences";
import type { TabAnimationStyle } from "../../utils/animationUtils";

/** Subscribes to the user's selected tab switching animation style (`off`, `slide`, `gooey`, `rubber`). */
export function useTabAnimationStyle(): TabAnimationStyle {
  return useAnimationPreferences().tabStyle;
}
