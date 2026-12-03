export interface SlideshowSnapshot {
  readonly playing: boolean;
  readonly delay: number;
  readonly loop: boolean;
  readonly paused: boolean;
}

export function createSlideshow(advance: () => void, changed: () => void) {
  let snapshot: SlideshowSnapshot = Object.freeze({
    playing: false,
    delay: 5,
    loop: false,
    paused: false,
  });
  let position = 0;
  let total = 0;
  let ready = false;
  let blocked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const cancel = () => {
    generation++;
    clearTimeout(timer);
    timer = undefined;
  };
  const stop = () => {
    cancel();
    if (snapshot.playing || snapshot.paused)
      snapshot = Object.freeze({ ...snapshot, playing: false, paused: false });
  };
  const schedule = () => {
    if (!snapshot.playing || snapshot.paused || timer !== undefined) return;
    const identity = generation;
    timer = setTimeout(() => {
      if (identity !== generation) return;
      timer = undefined;
      if (position >= total && !snapshot.loop) stop();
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
      total = nextTotal;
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
    restart() {
      cancel();
      schedule();
    },
    stop,
  };
}
