import type { ImageMotionBoundary } from "./image-motion";
import {
  createProgressMotion,
  type ProgressDisplayTarget,
} from "./progress-motion";

export function createPullDown(options: {
  boundary?: ImageMotionBoundary;
  height(): number;
  width(): number;
  commit(): void;
}) {
  let base = 0;
  let completed: (() => void) | null = null;
  let display: ProgressDisplayTarget | null = null;
  const motion = createProgressMotion(
    options.boundary,
    {
      render: (position) => display?.render(position),
      animate(spring, finish) {
        if (!display?.animate)
          throw new Error("Close animations are unavailable.");
        return display.animate(spring, finish);
      },
    },
    () => {
      const finish = completed;
      completed = null;
      finish?.();
    },
  );
  let frame: number | null = null;
  let pending: { position: number; velocity: number } | null = null;
  let generation = 0;
  const flush = (discard = false) => {
    generation++;
    if (frame !== null) options.boundary?.cancelFrame(frame);
    frame = null;
    const point = pending;
    pending = null;
    if (point && !discard) motion.drag(point.position, point.velocity);
  };
  const unsubscribe = options.boundary?.subscribeInterruption?.(() => {
    if (completed) motion.finish(1);
  });
  return {
    hasDisplay: () => display !== null,
    busy: () => motion.active(),
    begin() {
      base = motion.take().position;
    },
    move(delta: number, velocity: number) {
      pending = { position: Math.max(0, Math.min(1, base + delta)), velocity };
      if (
        options.boundary?.reducedMotion() &&
        pending.position * options.height() >= options.width() * 0.3
      ) {
        flush();
        options.commit();
        return;
      }
      if (!options.boundary) {
        flush();
        return;
      }
      if (frame !== null) return;
      const identity = ++generation;
      frame = options.boundary.requestFrame(() => {
        if (identity !== generation) return;
        frame = null;
        flush();
      });
    },
    release(velocity: number) {
      flush();
      if (
        velocity >= -0.2 &&
        motion.get().position * options.height() >= options.width() * 0.3
      )
        options.commit();
      else motion.settle(0, velocity);
    },
    interrupt() {
      flush(true);
      motion.finish(0);
    },
    exit(finish: () => void) {
      flush();
      completed = finish;
      motion.settle(1, motion.get().velocity);
    },
    attach(next: ProgressDisplayTarget) {
      display = next;
      next.render(motion.get().position);
      return () => {
        if (display === next) display = null;
      };
    },
    dispose() {
      unsubscribe?.();
      flush(true);
      completed = null;
      motion.dispose();
      display = null;
    },
  };
}
