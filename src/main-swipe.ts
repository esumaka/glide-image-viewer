import type { ImageMotionBoundary } from "./image-motion";
import {
  createProgressMotion,
  type ProgressDisplayTarget,
} from "./progress-motion";
import { chooseSwipe } from "./spring";

export interface MainSwipeSnapshot {
  readonly active: boolean;
  readonly settling: boolean;
  readonly committed: boolean;
  readonly coordinate: number;
}

/** Coordinates count pages, independently of the collection's looping positions. */
export function createMainSwipe(options: {
  boundary?: ImageMotionBoundary;
  display: ProgressDisplayTarget;
  commit(direction: number): void;
  begin(): void;
  changed(): void;
  end(): void;
  observed?(position: number, windowChanged: boolean): void;
}) {
  let logical = 0;
  let dragging = false;
  let running = false;
  let start = 0;
  let inherited = 0;
  let moved = false;
  let displacement = 0;
  let committed = false;
  let pending: { position: number; velocity: number } | null = null;
  let frame: number | null = null;
  const flush = () => {
    if (frame !== null) options.boundary?.cancelFrame(frame);
    frame = null;
    if (pending) motion.drag(pending.position, pending.velocity);
    pending = null;
  };
  let windowPage = 0;
  const motion = createProgressMotion(
    options.boundary,
    options.display,
    () => {
      running = false;
      dragging = false;
      committed = false;
      options.end();
      options.changed();
    },
    (position) => {
      const page = Math.floor(position);
      options.observed?.(position, page !== windowPage);
      if (page === windowPage) return;
      windowPage = page;
      options.display.render(position);
      options.changed();
    },
  );
  return {
    coordinates() {
      if (!running && !dragging) return [logical];
      const page = Math.floor(motion.get().position);
      return [...new Set([page - 1, page, page + 1, page + 2, logical])].sort(
        (a, b) => a - b,
      );
    },
    getSnapshot: (): MainSwipeSnapshot =>
      Object.freeze({
        active: running || dragging,
        settling: running && !dragging,
        committed,
        coordinate: logical,
      }),
    busy: () => running || dragging,
    begin() {
      const point = motion.take();
      start = point.position;
      inherited = point.velocity;
      moved = false;
      displacement = 0;
      dragging = true;
      if (!running) options.begin();
      running = true;
      options.changed();
    },
    move(delta: number, velocity: number) {
      moved = true;
      displacement = -delta;
      pending = {
        position: start + Math.max(-1, Math.min(1, -delta)),
        velocity: -velocity,
      };
      if (!options.boundary) flush();
      else if (frame === null) frame = options.boundary.requestFrame(flush);
    },
    release(velocity: number) {
      flush();
      const speed = moved ? -velocity : inherited;
      const direction = chooseSwipe(displacement, speed);
      dragging = false;
      if (direction) {
        committed = true;
        logical += direction;
        options.commit(direction);
      }
      options.changed();
      motion.settle(logical, speed);
    },
    interrupt() {
      if (!running && !dragging) return;
      flush();
      dragging = false;
      motion.finish(logical);
    },
    dispose() {
      if (frame !== null) options.boundary?.cancelFrame(frame);
      frame = null;
      pending = null;
      running = false;
      dragging = false;
      motion.dispose();
    },
  };
}
