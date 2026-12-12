import type { ImageMotionBoundary } from "../image/motion";
import { createSpring, type Spring } from "./spring";

export interface ProgressDisplayTarget {
  render(position: number): void;
  animate?(
    spring: Spring,
    finish: () => void,
  ): { currentTime(): number; cancel(): void };
}

/** One displayed position and velocity, including native-timeline takeover. */
export function createProgressMotion(
  boundary: ImageMotionBoundary | undefined,
  display: ProgressDisplayTarget,
  settled: () => void,
  // Native samples let finite windows follow the display without repainting every frame.
  observed?: (position: number) => void,
) {
  let point = { position: 0, velocity: 0 };
  let target = 0;
  let frame: number | null = null;
  let native: {
    spring: Spring;
    animation: { currentTime(): number; cancel(): void };
  } | null = null;
  let generation = 0;
  let active = false;
  const paint = (next: typeof point) => {
    point = next;
    display.render(point.position);
    observed?.(point.position);
  };
  const cancel = () => {
    generation++;
    if (frame !== null) boundary?.cancelFrame(frame);
    frame = null;
    native?.animation.cancel();
    native = null;
    active = false;
  };
  const take = () => {
    if (native) paint(native.spring.sample(native.animation.currentTime()));
    cancel();
    return { ...point };
  };
  const finish = (position = target) => {
    target = position;
    cancel();
    paint({ position: target, velocity: 0 });
    settled();
  };
  return {
    take,
    active: () => active,
    get: () => ({ ...point }),
    drag(position: number, velocity: number) {
      cancel();
      target = position;
      paint({ position, velocity });
    },
    settle(position: number, velocity: number) {
      take();
      target = position;
      const spring = createSpring(point.position, target, velocity);
      if (!boundary || boundary.reducedMotion() || !spring.duration) {
        finish();
        return;
      }
      active = true;
      const identity = generation;
      if (display.animate) {
        try {
          const animation = display.animate(spring, () => {
            if (identity === generation) finish();
          });
          if (identity !== generation) animation.cancel();
          else {
            native = { spring, animation };
            if (observed) {
              const observe = () => {
                if (identity !== generation || !native) return;
                frame = null;
                point = spring.sample(animation.currentTime());
                observed(point.position);
                frame = boundary.requestFrame(observe);
              };
              frame = boundary.requestFrame(observe);
            }
          }
          return;
        } catch {
          display.render(point.position);
        }
      }
      const start = boundary.now();
      const step = () => {
        if (identity !== generation) return;
        frame = null;
        const time = boundary.now() - start;
        if (time >= spring.duration) {
          finish();
          return;
        }
        paint(spring.sample(time));
        frame = boundary.requestFrame(step);
      };
      frame = boundary.requestFrame(step);
    },
    finish,
    dispose: cancel,
  };
}
