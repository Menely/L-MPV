/**
 * Global custom tooltip manager that intercepts native HTML `title` attributes
 * (and optional `data-tooltip`) so WebView2's unstyled system tooltip boxes are
 * replaced with a single themed, glassmorphic, viewport-clamped floating tooltip.
 *
 * Zero React overhead: attaches capture-phase DOM listeners once in `main.tsx`
 * and mutates only a single fixed element attached to `document.body`.
 */

const TOOLTIP_ID = "lmpv-global-tooltip";
const STASH_ATTR = "data-lmpv-title-stash";
const COLD_DELAY_MS = 320;
const WARM_DELAY_MS = 60;
const FOCUS_DELAY_MS = 120;
const WARM_WINDOW_MS = 420;
const VIEWPORT_MARGIN_PX = 8;
const OFFSET_PX = 8;
const BOTTOM_ZONE_PX = 120;

function readTooltipText(el: HTMLElement): string {
  const explicit = el.getAttribute("data-tooltip");
  if (explicit !== null) return explicit.trim();
  const title = el.getAttribute("title");
  if (title !== null) return title.trim();
  const stashed = el.getAttribute(STASH_ATTR);
  return stashed ? stashed.trim() : "";
}

function findTooltipHost(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  let node: Element | null = target;
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      const hasAttr =
        node.hasAttribute("data-tooltip") ||
        node.hasAttribute("title") ||
        node.hasAttribute(STASH_ATTR);
      if (hasAttr && readTooltipText(node).length > 0) {
        return node;
      }
    }
    node = node.parentElement;
  }
  return null;
}

export function initTooltipLayer(): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  let tooltipEl = document.getElementById(TOOLTIP_ID) as HTMLDivElement | null;
  if (!tooltipEl) {
    tooltipEl = document.createElement("div");
    tooltipEl.id = TOOLTIP_ID;
    tooltipEl.className = "lmpv-tooltip";
    tooltipEl.setAttribute("role", "tooltip");
    tooltipEl.setAttribute("aria-hidden", "true");
    document.body.appendChild(tooltipEl);
  }

  let activeEl: HTMLElement | null = null;
  let activeObserver: MutationObserver | null = null;
  let showTimer: number | null = null;
  let isVisible = false;
  let lastHiddenAt = -Infinity;
  let pointerInside = false;

  const clearShowTimer = () => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const stashTitle = (el: HTMLElement) => {
    const raw = el.getAttribute("title");
    if (raw !== null) {
      el.setAttribute(STASH_ATTR, raw);
      el.removeAttribute("title");
    }
  };

  const restoreTitle = (el: HTMLElement) => {
    const stashed = el.getAttribute(STASH_ATTR);
    if (stashed !== null) {
      // Only restore when React/DOM did not write a newer `title` while hovered.
      if (!el.hasAttribute("title")) {
        el.setAttribute("title", stashed);
      }
      el.removeAttribute(STASH_ATTR);
    }
    if (el.getAttribute("aria-describedby") === TOOLTIP_ID) {
      el.removeAttribute("aria-describedby");
    }
  };

  const detachObserver = () => {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
  };

  const positionTooltip = (el: HTMLElement) => {
    if (!tooltipEl) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Reset position before measuring intrinsic size.
    tooltipEl.style.left = "0px";
    tooltipEl.style.top = "0px";
    const tipW = tooltipEl.offsetWidth;
    const tipH = tooltipEl.offsetHeight;

    const nearBottom = rect.bottom > vh - BOTTOM_ZONE_PX;
    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN_PX;
    const spaceAbove = rect.top - VIEWPORT_MARGIN_PX;

    let placeTop = nearBottom;
    if (placeTop && spaceAbove < tipH + OFFSET_PX && spaceBelow > spaceAbove) {
      placeTop = false;
    } else if (!placeTop && spaceBelow < tipH + OFFSET_PX && spaceAbove > spaceBelow) {
      placeTop = true;
    }

    const rawTop = placeTop ? rect.top - tipH - OFFSET_PX : rect.bottom + OFFSET_PX;
    const top = Math.max(VIEWPORT_MARGIN_PX, Math.min(vh - tipH - VIEWPORT_MARGIN_PX, rawTop));

    const rawLeft = rect.left + rect.width / 2 - tipW / 2;
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(vw - tipW - VIEWPORT_MARGIN_PX, rawLeft));

    tooltipEl.setAttribute("data-side", placeTop ? "top" : "bottom");
    tooltipEl.style.left = `${Math.round(left)}px`;
    tooltipEl.style.top = `${Math.round(top)}px`;
  };

  const showNow = (el: HTMLElement) => {
    if (!tooltipEl) return;
    const text = readTooltipText(el);
    if (!text) return;
    tooltipEl.textContent = text;
    positionTooltip(el);
    tooltipEl.setAttribute("data-visible", "true");
    tooltipEl.setAttribute("aria-hidden", "false");
    el.setAttribute("aria-describedby", TOOLTIP_ID);
    isVisible = true;
  };

  const hideTooltip = () => {
    clearShowTimer();
    detachObserver();
    if (activeEl) {
      restoreTitle(activeEl);
      activeEl = null;
    }
    if (isVisible && tooltipEl) {
      tooltipEl.setAttribute("data-visible", "false");
      tooltipEl.setAttribute("aria-hidden", "true");
      isVisible = false;
      lastHiddenAt = performance.now();
    }
    pointerInside = false;
  };

  const activateHost = (el: HTMLElement, delayMs: number) => {
    if (activeEl === el) {
      if (isVisible) {
        const nextText = readTooltipText(el);
        if (tooltipEl && nextText && tooltipEl.textContent !== nextText) {
          tooltipEl.textContent = nextText;
          positionTooltip(el);
        }
      }
      return;
    }

    const wasWarm = isVisible || performance.now() - lastHiddenAt < WARM_WINDOW_MS;
    hideTooltip();

    activeEl = el;
    stashTitle(el);

    activeObserver = new MutationObserver(() => {
      if (!activeEl) return;
      const freshTitle = activeEl.getAttribute("title");
      if (freshTitle !== null) {
        activeEl.setAttribute(STASH_ATTR, freshTitle);
        activeEl.removeAttribute("title");
      }
      if (isVisible && tooltipEl) {
        const updated = readTooltipText(activeEl);
        if (!updated) {
          hideTooltip();
        } else if (tooltipEl.textContent !== updated) {
          tooltipEl.textContent = updated;
          positionTooltip(activeEl);
        }
      }
    });
    activeObserver.observe(el, {
      attributes: true,
      attributeFilter: ["title", "data-tooltip"],
    });

    const effectiveDelay = wasWarm ? Math.min(delayMs, WARM_DELAY_MS) : delayMs;
    showTimer = window.setTimeout(() => {
      showTimer = null;
      if (activeEl === el && el.isConnected) {
        showNow(el);
      }
    }, effectiveDelay);
  };

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const host = findTooltipHost(event.target);
    if (!host) {
      if (activeEl) hideTooltip();
      return;
    }
    activateHost(host, COLD_DELAY_MS);
    pointerInside = true;
  };

  const onPointerOut = (event: PointerEvent) => {
    if (!activeEl) return;
    const next = event.relatedTarget;
    if (next instanceof Node && activeEl.contains(next)) return;
    hideTooltip();
  };

  const onFocusIn = (event: FocusEvent) => {
    if (pointerInside) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    let focusVisible = false;
    try {
      focusVisible = target.matches(":focus-visible");
    } catch {
      focusVisible = false;
    }
    if (!focusVisible) return;
    const host = findTooltipHost(target);
    if (host) {
      activateHost(host, FOCUS_DELAY_MS);
    }
  };

  const onFocusOut = () => {
    if (!pointerInside) {
      hideTooltip();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      hideTooltip();
    }
  };

  document.addEventListener("pointerover", onPointerOver, true);
  document.addEventListener("pointerout", onPointerOut, true);
  document.addEventListener("pointerdown", hideTooltip, true);
  document.addEventListener("wheel", hideTooltip, { capture: true, passive: true });
  document.addEventListener("scroll", hideTooltip, { capture: true, passive: true });
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", hideTooltip);
  window.addEventListener("resize", hideTooltip);

  return () => {
    hideTooltip();
    document.removeEventListener("pointerover", onPointerOver, true);
    document.removeEventListener("pointerout", onPointerOut, true);
    document.removeEventListener("pointerdown", hideTooltip, true);
    document.removeEventListener("wheel", hideTooltip, true);
    document.removeEventListener("scroll", hideTooltip, true);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", hideTooltip);
    window.removeEventListener("resize", hideTooltip);
    if (tooltipEl && tooltipEl.parentNode) {
      tooltipEl.parentNode.removeChild(tooltipEl);
    }
  };
}
