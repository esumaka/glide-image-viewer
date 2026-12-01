export interface FilmstripInput {
  readonly type: "wheel";
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: 0 | 1 | 2;
  readonly wheelDeltaX?: number;
  readonly wheelDeltaY?: number;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

/** Owns wheel accumulation, not filmstrip geometry or animation. */
export function createFilmstripInput(options: {
  readonly width: () => number;
  readonly pauseOriginals: (paused: boolean) => void;
  readonly select: (direction: "next" | "previous") => void;
}) {
  let remainder = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    discard() {
      remainder = 0;
    },
    dispose() {
      clearTimeout(timer);
      remainder = 0;
    },
    handle(event: FilmstripInput): "accepted" | "ignored" | "invalid" {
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
      options.pauseOriginals(true);
      clearTimeout(timer);
      timer = setTimeout(() => options.pauseOriginals(false), 251);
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
      for (let index = 0; index < Math.abs(steps); index++)
        options.select(steps > 0 ? "next" : "previous");
      return "accepted";
    },
  };
}
