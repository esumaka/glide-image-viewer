export type BrowserActionError =
  | "fullscreen-permission"
  | "fullscreen-unsupported"
  | "fullscreen-denied"
  | "fullscreen-unavailable"
  | "download-unavailable"
  | "download-failed";

export interface OriginalDownload {
  readonly url: string;
  readonly filename: string;
}

export type OriginalDownloadBoundary = (file: OriginalDownload) => void;

export interface BrowserActionsSnapshot {
  readonly fullscreen: boolean;
  readonly error: BrowserActionError | null;
}

export interface FullscreenTarget {
  unavailableReason(): BrowserActionError | null;
  isFullscreen(): boolean;
  ownsFullscreen(): boolean;
  request(): Promise<void>;
  exit(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export function createBrowserActions(
  publish: () => void,
  download?: OriginalDownloadBoundary,
) {
  let snapshot: BrowserActionsSnapshot = Object.freeze({
    fullscreen: false,
    error: null,
  });
  let target: FullscreenTarget | null = null;
  let unsubscribe = () => {};
  let pending: Promise<void> | null = null;
  let stopped = false;
  const update = () => {
    if (stopped) return;
    snapshot = Object.freeze({
      ...snapshot,
      fullscreen: target?.isFullscreen() ?? false,
    });
    publish();
  };
  return {
    getSnapshot: () => snapshot,
    attach(next: FullscreenTarget) {
      unsubscribe();
      target = next;
      unsubscribe = next.subscribe(update);
      update();
      return () => {
        if (stopped || target !== next) return;
        unsubscribe();
        target = null;
      };
    },
    toggle() {
      if (stopped || pending) return "ignored" as const;
      const current = target;
      if (!current) return "ignored" as const;
      const unavailable = current.isFullscreen()
        ? null
        : current.unavailableReason();
      if (unavailable) {
        snapshot = Object.freeze({ ...snapshot, error: unavailable });
        publish();
        return "accepted" as const;
      }
      const failed = (error: unknown) => {
        if (stopped || target !== current) return;
        snapshot = Object.freeze({
          ...snapshot,
          error:
            error instanceof DOMException && error.name === "NotAllowedError"
              ? "fullscreen-denied"
              : "fullscreen-unavailable",
        });
        publish();
      };
      try {
        const request = current.isFullscreen()
          ? current.exit()
          : current.request();
        const operation = Promise.resolve(request)
          .catch(failed)
          .then(() => {
            if (pending === operation) pending = null;
          });
        pending = operation;
      } catch (error) {
        failed(error);
      }
      return "accepted" as const;
    },
    download(file: OriginalDownload | null) {
      if (stopped) return "ignored" as const;
      if (!file || !download) {
        snapshot = Object.freeze({
          ...snapshot,
          error: "download-unavailable",
        });
        publish();
        return "accepted" as const;
      }
      try {
        download(file);
      } catch {
        snapshot = Object.freeze({ ...snapshot, error: "download-failed" });
        publish();
      }
      return "accepted" as const;
    },
    dismissError() {
      snapshot = Object.freeze({ ...snapshot, error: null });
      publish();
    },
    stop(): void | Promise<void> {
      stopped = true;
      const current = target;
      const dispose = () => {
        unsubscribe();
        target = null;
      };
      const exitOwned = async () => {
        if (!current?.ownsFullscreen()) return;
        try {
          await current.exit();
        } catch {
          /* Closing remains available after a native rejection. */
        }
      };
      if (pending) return pending.then(exitOwned).finally(dispose);
      if (current?.ownsFullscreen()) return exitOwned().finally(dispose);
      dispose();
    },
  };
}
