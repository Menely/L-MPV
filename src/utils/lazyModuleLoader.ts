import { createElement, lazy, useEffect, useState, type FunctionComponent } from "react";

/**
 * Wraps a lazy-loaded function component so that once its module resolves, future mounts
 * render synchronously without suspending on an already-fulfilled Promise.
 */
export function createPreloadableView<TModule, TProps extends object = Record<string, never>>(
  loadModule: () => Promise<TModule>,
  pick: (module: TModule) => FunctionComponent<TProps>,
): {
  load: () => Promise<{ default: FunctionComponent<TProps> }>;
  View: FunctionComponent<TProps>;
} {
  let inflight: Promise<{ default: FunctionComponent<TProps> }> | undefined;
  let loaded: FunctionComponent<TProps> | undefined;

  const load = (): Promise<{ default: FunctionComponent<TProps> }> => {
    if (!inflight) {
      inflight = loadModule()
        .then((module) => {
          const component = pick(module);
          loaded = component;
          return { default: component };
        })
        .catch((error: unknown) => {
          inflight = undefined;
          return Promise.reject(error);
        });
    }
    return inflight;
  };

  const LazyComponent = lazy(load);

  const PreloadableView: FunctionComponent<TProps> = function PreloadableView(props) {
    // Capture resolved component status at mount so async completion never swaps element identity.
    const [{ syncComponent }] = useState(() => ({ syncComponent: loaded ?? null }));
    if (syncComponent) {
      return createElement(syncComponent, props);
    }
    return createElement(LazyComponent, props);
  };

  return { load, View: PreloadableView };
}

/**
 * Runs a background warmup callback after `delayMs` inside an idle slot when supported.
 */
export function useIdlePreload(
  enabled: boolean,
  delayMs: number,
  task: () => void,
  idleTimeoutMs = 1500,
): void {
  useEffect(() => {
    if (!enabled) return;
    let idleId: number | null = null;

    const scheduleIdle = () => {
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(task, { timeout: idleTimeoutMs });
      } else {
        task();
      }
    };

    const timerId = window.setTimeout(scheduleIdle, delayMs);
    return () => {
      window.clearTimeout(timerId);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [enabled, delayMs, task, idleTimeoutMs]);
}
