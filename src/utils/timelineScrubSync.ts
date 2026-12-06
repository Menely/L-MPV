/**
 * Synchronous channel for transferring timeline scrubbing position
 * without unnecessary re-renders of the control bar React tree.
 *
 * Allows the heatmap and other Canvas indicators to update
 * synchronously with the timeline thumb in the same animation frame (`requestAnimationFrame`),
 * without waiting for infrequent `mpv` polling ticks while paused or keyframe jumps.
 */

/** Duration (ms) to hold the post-release target position until React confirms. */
const COMMIT_HOLD_TTL_MS = 200;

export interface TimelineScrubState {
  /** Whether timeline thumb scrubbing is currently active. */
  active: boolean;
  /** Target position in seconds during scrubbing or hold. */
  position: number | null;
  /** Normalized X-axis coordinate [0..1] for exact alignment with the thumb. */
  ratio: number | null;
  /** Timeline duration in seconds at the time of update. */
  duration: number;
  /** Flag indicating a target recently locked after mouse button release. */
  committed: boolean;
  /** Timestamp (`Date.now()`) when the target was locked after mouse release. */
  committedAtMs: number;
}

export type TimelineScrubListener = (state: TimelineScrubState) => void;

const INITIAL_SCRUB_STATE: TimelineScrubState = {
  active: false,
  position: null,
  ratio: null,
  duration: 0,
  committed: false,
  committedAtMs: 0,
};

/**
 * Clamps a numeric value to the closed interval `[minValue, maxValue]`.
 */
function clampNumber(value: number, minValue: number, maxValue: number): number {
  return Math.max(minValue, Math.min(maxValue, value));
}

/**
 * Validates and normalizes incoming timeline scrubbing coordinates.
 */
function normalizeScrubCoords(
  position: number,
  ratio: number,
  duration: number
): { position: number; ratio: number; duration: number } | null {
  if (
    !Number.isFinite(position) ||
    !Number.isFinite(ratio) ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return null;
  }

  const safeRatio = clampNumber(ratio, 0, 1);
  const safePosition = clampNumber(position, 0, duration);
  return {
    position: safePosition,
    ratio: safeRatio,
    duration,
  };
}

/**
 * Computes the final position and duration for rendering the heatmap
 * while accounting for active timeline scrubbing.
 */
export function resolveWaveformRenderPosition(
  playerPosition: number,
  playerDuration: number,
  scrubState: TimelineScrubState | null,
  nowMs: number = Date.now()
): { position: number; duration: number } {
  const safeDuration =
    Number.isFinite(playerDuration) && playerDuration > 0
      ? playerDuration
      : scrubState && Number.isFinite(scrubState.duration) && scrubState.duration > 0
      ? scrubState.duration
      : 0;

  if (!scrubState) {
    return { position: playerPosition, duration: safeDuration };
  }

  const isFreshCommit =
    scrubState.committed && nowMs - scrubState.committedAtMs <= COMMIT_HOLD_TTL_MS;

  if (!scrubState.active && !isFreshCommit) {
    return { position: playerPosition, duration: safeDuration };
  }

  if (scrubState.ratio !== null && Number.isFinite(scrubState.ratio) && safeDuration > 0) {
    return {
      position: clampNumber(scrubState.ratio, 0, 1) * safeDuration,
      duration: safeDuration,
    };
  }

  if (scrubState.position !== null && Number.isFinite(scrubState.position)) {
    return {
      position: Math.max(0, scrubState.position),
      duration: safeDuration,
    };
  }

  return { position: playerPosition, duration: safeDuration };
}

/**
 * Synchronization bus for timeline scrubbing state (Observer pattern).
 */
export class TimelineScrubBus {
  private state: TimelineScrubState = { ...INITIAL_SCRUB_STATE };
  private readonly listeners = new Set<TimelineScrubListener>();

  /** Get the current snapshot of scrubbing state. */
  public getSnapshot(): TimelineScrubState {
    return this.state;
  }

  /** Subscribe to scrubbing position updates. Returns an unsubscribe function. */
  public subscribe(listener: TimelineScrubListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Update position during active thumb scrubbing. */
  public update(position: number, ratio: number, duration: number): void {
    const normalized = normalizeScrubCoords(position, ratio, duration);
    if (!normalized) {
      this.cancel();
      return;
    }

    this.state = {
      active: true,
      position: normalized.position,
      ratio: normalized.ratio,
      duration: normalized.duration,
      committed: false,
      committedAtMs: 0,
    };
    this.emit();
  }

  /** Lock the target position on mouse release until seekTo completes. */
  public commit(position: number, ratio: number, duration: number, nowMs: number = Date.now()): void {
    const normalized = normalizeScrubCoords(position, ratio, duration);
    if (!normalized) {
      this.cancel();
      return;
    }

    this.state = {
      active: false,
      position: normalized.position,
      ratio: normalized.ratio,
      duration: normalized.duration,
      committed: true,
      committedAtMs: nowMs,
    };
    this.emit();
  }

  /** Release the target hold after React state commit without an extra emit. */
  public acknowledgeCommit(): void {
    if (!this.state.active && this.state.committed) {
      this.state = { ...INITIAL_SCRUB_STATE };
    }
  }

  /** Immediately reset scrubbing state (on cancel or unmount). */
  public cancel(): void {
    const wasEmpty =
      !this.state.active &&
      !this.state.committed &&
      this.state.position === null &&
      this.state.ratio === null;
    if (wasEmpty) return;

    this.state = { ...INITIAL_SCRUB_STATE };
    this.emit();
  }

  private emit(): void {
    const snapshot = this.state;
    this.listeners.forEach((listener) => {
      listener(snapshot);
    });
  }
}

/** Singleton scrubbing bus coordinating the timeline and heatmap. */
export const timelineScrubSync = new TimelineScrubBus();
