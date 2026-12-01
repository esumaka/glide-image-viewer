export interface FilmstripInput {
  readonly type: "wheel";
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: 0 | 1 | 2;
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
      const raw =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.deltaY;
      if (!raw) return "ignored";
      options.pauseOriginals(true);
      clearTimeout(timer);
      timer = setTimeout(() => options.pauseOriginals(false), 251);
      let steps: number;
      if (event.deltaMode === 1) {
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
