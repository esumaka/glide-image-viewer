import type { ImageInput } from "./image-input";
import type { ImageMotionBoundary } from "./image-motion";
import {
  createProgressMotion,
  type ProgressDisplayTarget,
} from "./progress-motion";
import { chooseSwipe } from "./spring";

export function createInformationMotion(options: {
  boundary?: ImageMotionBoundary;
  open: boolean;
  changed(): void;
}) {
  let target = Number(options.open);
  let dragging = false;
  let settling = false;
  let base = target;
  let stable = target;
  let pointer: {
    id: number;
    start: number;
    latest: number;
    samples: Array<{ y: number; time: number }>;
  } | null = null;
  const now = () => options.boundary?.now() ?? performance.now();
  let display: ProgressDisplayTarget | null = null;
  const motion = createProgressMotion(
    options.boundary,
    {
      render: (position) => display?.render(position),
      animate(spring, finish) {
        if (!display?.animate)
          throw new Error("Information animations are unavailable.");
        return display.animate(spring, finish);
      },
    },
    () => {
      settling = false;
      options.changed();
    },
  );
  motion.drag(target, 0);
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
  const drag = (position: number, velocity: number) => {
    pending = { position: Math.max(0, Math.min(1, position)), velocity };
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
  };
  const begin = () => {
    base = motion.take().position;
    stable = target;
    dragging = true;
    settling = false;
    options.changed();
  };
  const settle = (next: number, velocity: number) => {
    flush();
    target = next;
    dragging = false;
    settling = true;
    options.changed();
    motion.settle(target, velocity);
  };
  const interrupt = () => {
    flush(true);
    if (dragging) target = stable;
    pointer = null;
    dragging = false;
    motion.finish(target);
  };
  return {
    handling: () => pointer !== null,
    handle(
      input: ImageInput,
      height: number,
    ): "accepted" | "ignored" | "invalid" {
      if (
        input.type === "pointercancel" ||
        input.type === "lostpointercapture"
      ) {
        if (!pointer || pointer.id !== input.pointerId) return "ignored";
        interrupt();
        return "accepted";
      }
      if (
        input.type !== "pointerdown" &&
        input.type !== "pointermove" &&
        input.type !== "pointerup"
      )
        return "ignored";
      if (![input.x, input.y].every(Number.isFinite)) return "invalid";
      if (input.type === "pointerdown") {
        if (
          pointer ||
          input.pointerType !== "touch" ||
          (!target && !settling) ||
          (input.button && input.button !== 0)
        )
          return "ignored";
        begin();
        pointer = {
          id: input.pointerId,
          start: input.y,
          latest: input.y,
          samples: [{ y: input.y, time: now() }],
        };
        return "accepted";
      }
      if (!pointer || pointer.id !== input.pointerId) return "ignored";
      pointer.latest = input.y;
      const point = { y: input.y, time: now() };
      if (pointer.samples.at(-1)?.time === point.time)
        pointer.samples[pointer.samples.length - 1] = point;
      else pointer.samples.push(point);
      while (
        pointer.samples.length > 2 &&
        ((pointer.samples[0]?.time ?? 0) < point.time - 90 ||
          pointer.samples.length > 16)
      )
        pointer.samples.shift();
      const first = pointer.samples[0];
      const elapsed = first ? point.time - first.time : 0;
      const velocity =
        first && elapsed >= 8 && elapsed <= 90
          ? (point.y - first.y) / (elapsed / 1000) / height
          : 0;
      const delta = (input.y - pointer.start) / height;
      drag(base - delta, -velocity);
      if (input.type === "pointerup") {
        pointer = null;
        settle(
          delta === 0 && velocity === 0
            ? stable
            : Number(chooseSwipe(delta, velocity) <= 0),
          -velocity,
        );
      }
      return "accepted";
    },
    snapshot: () => ({
      open: !!target,
      dragging,
      settling,
      visible: !!target || dragging || settling,
    }),
    begin,
    move(delta: number, velocity: number) {
      drag(base + delta, velocity);
    },
    release(velocity: number) {
      flush();
      settle(Number(motion.get().position + velocity * 0.16 >= 0.5), velocity);
    },
    set(open: boolean) {
      const point = motion.take();
      settle(Number(open), point.velocity);
    },
    interrupt,
    attach(next: ProgressDisplayTarget) {
      display = next;
      next.render(motion.get().position);
      return () => {
        if (display === next) display = null;
      };
    },
    dispose() {
      flush(true);
      motion.dispose();
      pointer = null;
      display = null;
    },
  };
}
