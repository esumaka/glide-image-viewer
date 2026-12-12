import type { ImageInput } from "../image/input";
import type { ImageMotionBoundary } from "../image/motion";

export type FilmstripInput =
  | Exclude<ImageInput, { readonly type: "wheel" }>
  | {
      readonly type: "wheel";
      readonly deltaX: number;
      readonly deltaY: number;
      readonly deltaMode: 0 | 1 | 2;
      readonly wheelDeltaX?: number;
      readonly wheelDeltaY?: number;
      readonly ctrlKey?: boolean;
      readonly metaKey?: boolean;
    };

/** Owns touch recognition, wheel accumulation and the originals idle gate. */
export function createFilmstripInput(options: {
  readonly width: () => number;
  readonly pauseOriginals: (paused: boolean) => void;
  readonly select: (direction: "next" | "previous", steps: number) => void;
  readonly boundary?: ImageMotionBoundary;
  readonly stride: () => number;
  readonly beginTouch: () => number;
  readonly holdTouch: () => number | null;
  readonly dragTouch: (coordinate: number) => number;
  readonly endTouch: (immediate?: boolean) => boolean;
  readonly releaseTouch: (velocity: number, done: () => void) => void;
}) {
  let remainder = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pointer: {
    id: number;
    x: number;
    y: number;
    origin: number;
    resumed: boolean;
    dragging: boolean;
    lastX: number;
    lastTime: number;
    velocity: number;
  } | null = null;
  const now = () => options.boundary?.now() ?? Date.now();
  const resume = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      options.pauseOriginals(false);
    }, 251);
  };
  return {
    active: () => pointer !== null,
    discard(immediate = false) {
      remainder = 0;
      const ended = options.endTouch(immediate);
      if (pointer || ended) {
        pointer = null;
        resume();
      }
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      remainder = 0;
      pointer = null;
    },
    handle(event: FilmstripInput): "accepted" | "ignored" | "invalid" {
      if (event.type !== "wheel") {
        if (event.type === "consume") return "ignored";
        if (
          event.type === "interrupt" ||
          event.type === "pointercancel" ||
          event.type === "lostpointercapture"
        ) {
          if (
            event.type !== "interrupt" &&
            (!pointer || pointer.id !== event.pointerId)
          )
            return "ignored";
          const hadPointer = pointer !== null;
          pointer = null;
          if (!options.endTouch(true) && !hadPointer) return "ignored";
          resume();
          return "accepted";
        }
        if (event.pointerType !== "touch") return "ignored";
        if (![event.x, event.y].every(Number.isFinite)) return "invalid";
        if (event.type === "pointerdown") {
          if (pointer) return "ignored";
          remainder = 0;
          if (timer !== undefined) clearTimeout(timer);
          timer = undefined;
          const coordinate = options.holdTouch();
          pointer = {
            id: event.pointerId,
            x: event.x,
            y: event.y,
            origin: coordinate ?? 0,
            resumed: coordinate !== null,
            dragging: false,
            lastX: event.x,
            lastTime: now(),
            velocity: 0,
          };
          return "accepted";
        }
        if (!pointer || pointer.id !== event.pointerId) return "ignored";
        if (event.type === "pointerup") {
          const released = pointer;
          pointer = null;
          if (released.dragging || released.resumed)
            options.releaseTouch(
              !released.dragging || now() - released.lastTime > 100
                ? 0
                : released.velocity,
              resume,
            );
          else options.releaseTouch(0, resume);
          return "accepted";
        }
        const delta = event.x - pointer.x;
        const movement = pointer.dragging ? event.x - pointer.lastX : delta;
        const elapsed = now() - pointer.lastTime;
        if (elapsed > 0)
          pointer.velocity =
            (-(event.x - pointer.lastX) / options.stride() / elapsed) * 1000;
        pointer.lastX = event.x;
        pointer.lastTime = now();
        if (
          !pointer.dragging &&
          Math.abs(delta) >= 8 &&
          Math.abs(delta) >= Math.abs(event.y - pointer.y) * 1.2
        ) {
          pointer.dragging = true;
          options.pauseOriginals(true);
          if (!pointer.resumed) pointer.origin = options.beginTouch();
        }
        if (pointer.dragging)
          pointer.origin = options.dragTouch(
            pointer.origin - movement / options.stride(),
          );
        return "accepted";
      }
      if (pointer) return "ignored";
      if (event.ctrlKey || event.metaKey) {
        remainder = 0;
        return "ignored";
      }
      if (![event.deltaX, event.deltaY].every(Number.isFinite))
        return "invalid";
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const raw = horizontal ? event.deltaX : event.deltaY;
      const legacy = horizontal ? event.wheelDeltaX : event.wheelDeltaY;
      if (!raw) return "ignored";
      options.endTouch();
      options.pauseOriginals(true);
      resume();
      let steps: number;
      if (
        event.deltaMode === 0 &&
        legacy !== undefined &&
        Number.isFinite(legacy) &&
        legacy !== 0 &&
        legacy % 120 === 0 &&
        Math.sign(legacy) === -Math.sign(raw) &&
        Math.abs(Math.abs(legacy) - Math.abs(raw)) > 1
      ) {
        // Chrome exposes discrete notches in 120-unit legacy deltas, but its
        // precision touchpad deltas mirror CSS pixels instead of notch units.
        remainder = 0;
        steps = -legacy / 120;
      } else if (event.deltaMode === 1) {
        remainder = 0;
        steps = Math.sign(raw);
      } else {
        const delta = raw * (event.deltaMode === 2 ? options.width() : 1);
        if (Math.sign(delta) !== Math.sign(remainder)) remainder = 0;
        remainder += delta;
        steps = Math.trunc(remainder / 80);
        remainder -= steps * 80;
      }
      if (!Number.isSafeInteger(steps)) return "invalid";
      if (steps)
        options.select(steps > 0 ? "next" : "previous", Math.abs(steps));
      return "accepted";
    },
  };
}
