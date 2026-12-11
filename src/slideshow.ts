import type { ViewerPreferences } from "./viewer-preferences";

export interface SlideshowSnapshot {
  readonly playing: boolean;
  readonly delay: number;
  readonly loop: boolean;
  readonly random: boolean;
  readonly paused: boolean;
}

export function createSlideshow(
  advance: (position?: number) => void,
  changed: () => void,
  random: () => number = Math.random,
  settings: ViewerPreferences = { delay: 5, loop: false, random: false },
) {
  let snapshot: SlideshowSnapshot = Object.freeze({
    playing: false,
    delay: settings.delay,
    loop: settings.loop,
    random: settings.random,
    paused: false,
  });
  let position = 0;
  let total = 0;
  let ready = false;
  let blocked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const remainingPositions = new Map<number, number>();
  let remaining = 0;
  let lastDraw: number | undefined;
  let excludedFirst: number | undefined;
  const startRound = (excluded?: number) => {
    remainingPositions.clear();
    remaining = total;
    excludedFirst = excluded;
  };
  const draw = () => {
    // The first draw of a new loop skips the prior round's final position.
    let index = Math.floor(random() * (remaining - (excludedFirst ? 1 : 0)));
    if (excludedFirst && index >= excludedFirst - 1) index++;
    excludedFirst = undefined;
    const selected = remainingPositions.get(index) ?? index + 1;
    // Remove the draw from a virtual 1..total array without loading image data.
    remaining--;
    remainingPositions.set(
      index,
      remainingPositions.get(remaining) ?? remaining + 1,
    );
    remainingPositions.delete(remaining);
    lastDraw = selected;
    return selected;
  };
  const cancel = () => {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const stop = () => {
    cancel();
    remainingPositions.clear();
    remaining = 0;
    if (snapshot.playing || snapshot.paused)
      snapshot = Object.freeze({ ...snapshot, playing: false, paused: false });
  };
  const schedule = () => {
    if (!snapshot.playing || snapshot.paused || timer !== undefined) return;
    const identity = generation;
    timer = setTimeout(() => {
      if (identity !== generation) return;
      timer = undefined;
      if (snapshot.random) {
        if (remaining === 0 && snapshot.loop) startRound(lastDraw);
        if (remaining === 0) stop();
        else advance(draw());
      } else if (position >= total && !snapshot.loop) stop();
      else advance();
      changed();
    }, snapshot.delay * 1000);
  };
  return {
    getSnapshot: () => snapshot,
    update(
      nextPosition: number,
      nextTotal: number,
      displayable: boolean,
      busy: boolean,
    ) {
      if (
        nextPosition !== position ||
        displayable !== ready ||
        busy !== blocked
      )
        cancel();
      position = nextPosition;
      if (total !== nextTotal) {
        total = nextTotal;
        startRound();
      }
      ready = displayable;
      blocked = busy;
      if (total < 2) stop();
      const paused = snapshot.playing && (!ready || blocked);
      if (snapshot.paused !== paused)
        snapshot = Object.freeze({ ...snapshot, paused });
      schedule();
      return snapshot;
    },
    toggle() {
      if (total < 2) return "ignored" as const;
      if (snapshot.playing) stop();
      else {
        startRound();
        snapshot = Object.freeze({
          ...snapshot,
          playing: true,
          paused: !ready || blocked,
        });
        schedule();
      }
      return "accepted" as const;
    },
    setDelay(value: string) {
      if (!/^\d{0,2}$/.test(value)) return "invalid" as const;
      const delay =
        value === ""
          ? snapshot.delay
          : Math.max(1, Math.min(60, Number(value)));
      if (delay !== snapshot.delay) {
        cancel();
        snapshot = Object.freeze({ ...snapshot, delay });
        schedule();
      }
      return "accepted" as const;
    },
    toggleLoop() {
      snapshot = Object.freeze({ ...snapshot, loop: !snapshot.loop });
    },
    toggleRandom() {
      cancel();
      startRound();
      snapshot = Object.freeze({ ...snapshot, random: !snapshot.random });
      schedule();
    },
    restart() {
      cancel();
      schedule();
    },
    resetRound() {
      cancel();
      startRound();
    },
    stop,
  };
}
