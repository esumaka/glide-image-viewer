import type { ImagePose } from "./image-view";

export interface ImagePresentation extends ImagePose {
  readonly width: number;
  readonly height: number;
}

export interface ImageDisplayTarget {
  render(pose: ImagePresentation | null): void;
  animate?(
    from: ImagePresentation,
    to: ImagePresentation,
    finish: () => void,
  ): {
    currentTime(): number;
    cancel(): void;
  };
}

export interface ImageMotionBoundary {
  now(): number;
  requestFrame(callback: () => void): number;
  cancelFrame(id: number): void;
  reducedMotion(): boolean;
  subscribeInterruption?(listener: () => void): () => void;
}

export function createImageMotion(
  boundary?: ImageMotionBoundary,
  changed: () => void = () => {},
) {
  let target: ImageDisplayTarget | null = null;
  let committed: ImagePresentation | null = null;
  let rendered: ImagePresentation | null = null;
  let frame: number | null = null;
  let stopped = false;
  let generation = 0;
  let native: {
    readonly from: ImagePresentation;
    readonly to: ImagePresentation;
    readonly animation: ReturnType<NonNullable<ImageDisplayTarget["animate"]>>;
  } | null = null;
  const interpolate = (
    from: ImagePresentation,
    to: ImagePresentation,
    time: number,
  ): ImagePresentation => {
    const progress = Math.min(1, Math.max(0, time / 180));
    const eased = 1 - (1 - progress) ** 3;
    const between = (a: number, b: number) => a + (b - a) * eased;
    return Object.freeze({
      width: to.width,
      height: to.height,
      zoom: between(from.zoom, to.zoom),
      rotation: between(from.rotation, to.rotation),
      offset: Object.freeze({
        x: between(from.offset.x, to.offset.x),
        y: between(from.offset.y, to.offset.y),
      }),
    });
  };
  const paint = (pose: ImagePresentation | null) => {
    rendered = pose;
    target?.render(pose);
  };
  const cancel = () => {
    generation++;
    if (frame !== null) boundary?.cancelFrame(frame);
    frame = null;
    native?.animation.cancel();
    native = null;
  };
  const finish = () => {
    const active = frame !== null || native !== null;
    cancel();
    paint(committed);
    if (active) changed();
  };
  const unsubscribe = boundary?.subscribeInterruption?.(finish);
  return {
    busy: () => frame !== null || native !== null,
    attach(display: ImageDisplayTarget) {
      finish();
      target = display;
      paint(committed);
      return () => {
        if (target !== display) return;
        cancel();
        target = null;
      };
    },
    present(
      pose: ImagePresentation | null,
      animate = false,
      snapPrevious = false,
    ) {
      if (stopped) return;
      if (JSON.stringify(pose) === JSON.stringify(committed)) return;
      if (snapPrevious) finish();
      else if (native)
        paint(
          interpolate(native.from, native.to, native.animation.currentTime()),
        );
      const from = rendered;
      const wasActive = frame !== null || native !== null;
      cancel();
      committed = pose;
      if (
        !animate ||
        !from ||
        !pose ||
        !target ||
        !boundary ||
        boundary.reducedMotion()
      ) {
        paint(pose);
        if (wasActive) changed();
        return;
      }
      const start = boundary.now();
      const identity = generation;
      if (target.animate) {
        try {
          const animation = target.animate(from, pose, () => {
            if (stopped || identity !== generation) return;
            finish();
          });
          if (identity !== generation) animation.cancel();
          else {
            native = { from, to: pose, animation };
            changed();
          }
          return;
        } catch {
          paint(from);
        }
      }
      const step = () => {
        if (stopped || identity !== generation) return;
        frame = null;
        const progress = Math.min(
          1,
          Math.max(0, (boundary.now() - start) / 180),
        );
        paint(interpolate(from, pose, boundary.now() - start));
        if (progress < 1) frame = boundary.requestFrame(step);
        else changed();
      };
      frame = boundary.requestFrame(step);
      changed();
    },
    settle: finish,
    dispose() {
      if (stopped) return;
      finish();
      stopped = true;
      unsubscribe?.();
      target = null;
    },
  };
}
