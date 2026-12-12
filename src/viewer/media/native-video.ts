export interface VideoSnapshot {
  readonly active: boolean;
  readonly retrying: boolean;
  readonly status:
    | "idle"
    | "loading"
    | "playing"
    | "paused"
    | "failed"
    | "unsupported";
}

export interface VideoPlayback {
  mount(target: HTMLElement): void;
  play(): Promise<void>;
  release(): void;
}

export interface VideoBoundary {
  create(url: string, report: (event: VideoEvent) => void): VideoPlayback;
}

export type VideoEvent =
  | { readonly type: "play" | "playing" | "pause" | "ended" | "waiting" }
  | { readonly type: "progress" | "timeupdate"; readonly value: number }
  | { readonly type: "error"; readonly unsupported: boolean };

/** Owned by the session media resources, independently of static image budgets. */
export function createNativeVideo(
  boundary: VideoBoundary | undefined,
  changed: () => void,
) {
  let playback: VideoPlayback | null = null;
  let target: HTMLElement | null = null;
  let snapshot: VideoSnapshot = Object.freeze({
    active: false,
    retrying: false,
    status: "idle",
  });
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const previous = playback;
    playback = null;
    previous?.release();
    snapshot = Object.freeze({
      active: false,
      status: "idle",
      retrying: false,
    });
  };
  return {
    getSnapshot: () => snapshot,
    attach(node: HTMLElement) {
      target = node;
      playback?.mount(node);
      return () => {
        if (target === node) target = null;
      };
    },
    start(url: string): "accepted" | "ignored" {
      if (!boundary || playback) return "ignored";
      if (snapshot.status === "unsupported") return "ignored";
      const identity = ++generation;
      const retrying = snapshot.status === "failed";
      const progress = { progress: 0, timeupdate: 0 };
      const fail = (unsupported = false) => {
        if (identity !== generation) return;
        stop();
        snapshot = Object.freeze({
          active: false,
          retrying: false,
          status: unsupported ? "unsupported" : "failed",
        });
        changed();
      };
      const watch = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          fail();
        }, 30_000);
      };
      try {
        playback = boundary.create(url, (event) => {
          if (identity !== generation) return;
          if (event.type === "error") return fail(event.unsupported);
          if (event.type === "ended") stop();
          else if (event.type === "progress" || event.type === "timeupdate") {
            if (
              Number.isFinite(event.value) &&
              (event.type === "timeupdate"
                ? event.value !== progress.timeupdate
                : event.value > progress.progress)
            ) {
              progress[event.type] = event.value;
              if (snapshot.status !== "paused") watch();
            }
            return;
          } else if (event.type === "pause") {
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            snapshot = Object.freeze({
              active: true,
              status: "paused",
              retrying: false,
            });
          } else {
            if (event.type === "waiting" && snapshot.status === "paused")
              return;
            if (timer === undefined) watch();
            snapshot = Object.freeze({
              active: true,
              retrying: event.type === "playing" ? false : retrying,
              status: event.type === "playing" ? "playing" : "loading",
            });
          }
          changed();
        });
      } catch (error) {
        fail(error instanceof Error && error.name === "NotSupportedError");
        return "accepted";
      }
      snapshot = Object.freeze({ active: true, status: "loading", retrying });
      if (target) playback.mount(target);
      watch();
      changed();
      if (identity === generation)
        void playback
          .play()
          .catch((error: unknown) =>
            fail(error instanceof Error && error.name === "NotSupportedError"),
          );
      return "accepted";
    },
    stop,
  };
}
