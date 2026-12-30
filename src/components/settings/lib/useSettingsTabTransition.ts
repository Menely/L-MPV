import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import { useCallback, useLayoutEffect, useRef } from "react";

const TRANSITION_MS = 220;

function getPanelHeight(panel: HTMLDivElement, body: HTMLDivElement | null): number {
  const contentHeight = Math.round(panel.offsetHeight);
  if (!body) return contentHeight;

  // The modal body is the panel's scrollport. Long tabs can have a much
  // larger scrollHeight than the space available inside the max-height modal;
  // animating to that full height makes the flex modal cross its height cap
  // partway through the transition and shifts the centered dialog abruptly.
  const bodyStyle = window.getComputedStyle(body);
  const verticalPadding =
    Number.parseFloat(bodyStyle.paddingTop) + Number.parseFloat(bodyStyle.paddingBottom);
  const availableHeight = Math.max(0, Math.floor(body.clientHeight - verticalPadding));

  return Math.min(contentHeight, availableHeight);
}

/**
 * Smooth tab switching: panel height animation (old -> new).
 * Inner content switches immediately with no slide: translateX/opacity moved
 * all content into a composite layer, whose teardown caused a visual pop-in.
 * Motion is driven solely by height tweening (pure layout, no layers).
 *
 * Important: clip-path with -20px margin lives PERMANENTLY in CSS
 * (.settings-tab-panel); the hook never touches it — otherwise removing it at the end
 * would coincide with tween completion (snap). Margin keeps accordion box-shadows
 * (14-18px) visible during the transition.
 * Animated height is capped at the available scroll area: full content height
 * of tall tabs remains the body's scrollHeight, not the tween target.
 * Measured via offsetHeight (integer layout px): getBoundingClientRect() under
 * `zoom: var(--ui-scale)` returns visual px (see ContextMenu where rect is divided
 * by zoom) — writing rect into style would overestimate height.
 * Portable: layout reads only, no external writes.
 */
export function useSettingsTabTransition(activeTab: string, tabOrder: readonly string[]) {
  void tabOrder;
  const motionAllowed = useFeatureMotionAllowed("surfaces");
  const renderedTabRef = useRef(activeTab);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevTabRef = useRef(activeTab);
  const startHeightRef = useRef(0);

  // Call INSTEAD of setActiveTab. Returns false if the tab is unchanged.
  const beginSwitch = useCallback((next: string): boolean => {
    if (next === prevTabRef.current) return false;
    const panel = panelRef.current;
    if (panel && motionAllowed) {
      startHeightRef.current = getPanelHeight(panel, bodyRef.current);
      panel.style.height = `${startHeightRef.current}px`;
    } else {
      startHeightRef.current = 0;
    }
    prevTabRef.current = next;
    return true;
  }, [motionAllowed]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const body = bodyRef.current;
    if (body && renderedTabRef.current !== activeTab) body.scrollTop = 0;
    renderedTabRef.current = activeTab;
    const restoreBody = () => {
      if (body) body.style.overflowY = "";
    };
    if (!panel || !motionAllowed || startHeightRef.current <= 0) {
      if (panel) {
        panel.style.height = "";
        panel.style.transition = "";
      }
      startHeightRef.current = 0;
      restoreBody();
      return;
    }
    const h0 = startHeightRef.current;
    startHeightRef.current = 0;
    panel.style.height = "auto";
    const h1 = getPanelHeight(panel, body);
    if (Math.abs(h1 - h0) < 2) {
      panel.style.height = "";
      restoreBody();
      return;
    }
    // Hide body scrollbar while panel is transitioning, otherwise when narrowing
    // it flashes during animation even though it is not needed.
    // Do not suppress overflowY so scrolling is not blocked
    panel.style.height = `${h0}px`;
    void panel.offsetHeight; // reflow: transition starts from the old height
    panel.style.transition = `height ${TRANSITION_MS}ms cubic-bezier(0.16, 1, 0.3, 1)`;
    panel.style.height = `${h1}px`;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      panel.style.transition = "";
      panel.style.height = "";
      restoreBody();
    };
    // Bind completion to this tween, not queued events from a previous tab.
    // getAnimations flushes the target style and returns its current transition.
    const heightTransition = panel.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === "height"
      && animation.effect instanceof KeyframeEffect && animation.effect.target === panel,
    );
    void heightTransition?.finished.then(finish, () => {});
    const timer = window.setTimeout(finish, TRANSITION_MS + 40);

    return () => {
      window.clearTimeout(timer);
      done = true;
      restoreBody();
      panel.style.transition = "";
      panel.style.height = "";
    };
  }, [activeTab, motionAllowed]);

  return { bodyRef, panelRef, beginSwitch };
}
