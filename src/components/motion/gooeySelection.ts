import {
  buildGooeyTrajectories,
  evaluateGooeyFrame,
  parseCssColorToRgbAlpha,
  type GooeyFramePose,
  type SelectionRect,
} from "./gooeyGeometry";

export {
  buildGooeyTrajectories,
  evaluateGooeyFrame,
  GOOEY_DROPLET_COUNT,
  GOOEY_DURATION_MS,
  parseCssColorToRgbAlpha,
  type GooeyDropletPose,
  type GooeyFramePose,
  type GooeyParticleTrajectory,
  type SelectionRect,
} from "./gooeyGeometry";

export interface GooeySvgElements {
  svg: SVGSVGElement;
  group: SVGGElement;
  pill: SVGRectElement;
  droplets: SVGCircleElement[];
}

export interface GooeyTransitionHandle {
  cancel: () => void;
}

function applyPoseToSvg(
  elements: GooeySvgElements,
  pose: GooeyFramePose,
  baseAlpha: number,
): void {
  const { pill, droplets, groupAlphaMultiplier } = pose;
  const clampedR = Math.max(0, Math.min(pill.borderRadius, pill.width / 2, pill.height / 2)).toFixed(2);
  elements.group.style.opacity = String(Math.min(0.65, baseAlpha * groupAlphaMultiplier).toFixed(4));
  elements.pill.setAttribute("x", pill.left.toFixed(2));
  elements.pill.setAttribute("y", pill.top.toFixed(2));
  elements.pill.setAttribute("width", Math.max(0, pill.width).toFixed(2));
  elements.pill.setAttribute("height", Math.max(0, pill.height).toFixed(2));
  elements.pill.setAttribute("rx", clampedR);
  elements.pill.setAttribute("ry", clampedR);

  for (let i = 0; i < elements.droplets.length; i++) {
    const d = droplets[i];
    const circle = elements.droplets[i];
    if (!d) {
      circle.setAttribute("r", "0");
      continue;
    }
    circle.setAttribute("cx", d.cx.toFixed(2));
    circle.setAttribute("cy", d.cy.toFixed(2));
    circle.setAttribute("r", d.r.toFixed(2));
  }
}

/**
 * Runs a frame-rate-independent inline SVG metaball transition from `fromRect` to `toRect`
 * with curved wake and orbital droplets that merge seamlessly back into `marker`.
 */
export function startGooeySvgTransition(
  elements: GooeySvgElements,
  marker: HTMLSpanElement,
  fromRect: SelectionRect,
  toRect: SelectionRect,
  seed: number,
  onFramePill: (livePill: SelectionRect) => void,
  onComplete: () => void,
): GooeyTransitionHandle {
  let rafId: number | null = null;
  let finished = false;

  const computedBg = getComputedStyle(marker).backgroundColor;
  const { rgb, alpha } = parseCssColorToRgbAlpha(computedBg);

  elements.pill.setAttribute("fill", rgb);
  for (const circle of elements.droplets) {
    circle.setAttribute("fill", rgb);
  }

  const trajectories = buildGooeyTrajectories(fromRect, toRect, seed);
  const initialPose = evaluateGooeyFrame(fromRect, toRect, 0, trajectories);
  applyPoseToSvg(elements, initialPose, alpha);
  onFramePill(initialPose.pill);

  elements.svg.style.display = "block";
  marker.style.visibility = "hidden";

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    marker.style.visibility = "";
    elements.svg.style.display = "none";
  };

  const startTime = performance.now();

  const tick = (now: number) => {
    if (finished) return;
    const elapsed = now - startTime;
    const pose = evaluateGooeyFrame(fromRect, toRect, elapsed, trajectories);
    applyPoseToSvg(elements, pose, alpha);
    onFramePill(pose.pill);

    if (pose.done) {
      rafId = null;
      cleanup();
      onComplete();
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  return { cancel: cleanup };
}
