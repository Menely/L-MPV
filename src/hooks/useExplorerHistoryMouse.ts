import { useEffect, useRef } from "react";
import { bindExplorerHistoryMouse } from "../utils/explorerHistory";

interface ExplorerHistoryMouseOptions {
  active: boolean;
  panelActive: boolean;
  isPresent: boolean;
  back: () => void | Promise<unknown>;
  forward: () => void | Promise<unknown>;
  canGoBack: boolean;
  canGoForward: boolean;
  onNavigate: () => void;
  onRequestActivate?: () => void;
}

function navigate(actions: ExplorerHistoryMouseOptions, direction: -1 | 1): void {
  actions.onNavigate();
  void (direction < 0 ? actions.back() : actions.forward());
}

export function useExplorerHistoryMouse(options: ExplorerHistoryMouseOptions): void {
  const { active, panelActive, isPresent } = options;
  const pendingDirection = useRef<-1 | 1 | null>(null);
  const actions = useRef(options);
  actions.current = options;

  useEffect(() => {
    if (!panelActive || !isPresent) return;
    const unbind = bindExplorerHistoryMouse(window, direction => {
      const current = actions.current;
      if (direction < 0 ? !current.canGoBack : !current.canGoForward) return;
      if (!current.active) {
        pendingDirection.current = direction;
        current.onRequestActivate?.();
        return;
      }
      navigate(current, direction);
    });
    return () => {
      pendingDirection.current = null;
      unbind();
    };
  }, [panelActive, isPresent]);

  useEffect(() => {
    if (!panelActive || !isPresent || !active || pendingDirection.current === null) return;
    const direction = pendingDirection.current;
    pendingDirection.current = null;
    navigate(actions.current, direction);
  }, [active, panelActive, isPresent]);
}
