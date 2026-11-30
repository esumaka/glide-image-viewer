export interface DecodedThumbnail {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  release(): void;
}

export interface ThumbnailBoundary {
  request(url: string, signal: AbortSignal): Promise<Response>;
  decode(blob: Blob, signal: AbortSignal): Promise<DecodedThumbnail>;
}

export interface MediaSnapshot {
  readonly status: "unavailable" | "loading" | "ready" | "failed";
  readonly url: string | null;
  readonly resources: {
    readonly thumbnailBytes: number;
    readonly thumbnailDecodedBytes: number;
    readonly pendingRequests: number;
  };
}

const downloadBudget = 32 * 1024 * 1024;
const decodedBudget = 64 * 1024 * 1024;

export function createMediaResources(boundary?: ThumbnailBoundary) {
  const abort = new AbortController();
  const listeners = new Set<() => void>();
  let disposed = false;
  let decoded: DecodedThumbnail | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: MediaSnapshot = state("unavailable", null, 0, 0, 0);

  function state(
    status: MediaSnapshot["status"],
    url: string | null,
    thumbnailBytes: number,
    thumbnailDecodedBytes: number,
    pendingRequests: number,
  ): MediaSnapshot {
    return Object.freeze({
      status,
      url,
      resources: Object.freeze({
        thumbnailBytes,
        thumbnailDecodedBytes,
        pendingRequests,
      }),
    });
  }
  function publish(next: MediaSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  async function load(url: string) {
    if (!boundary) return;
    timer = setTimeout(() => {
      abort.abort();
      if (!disposed) publish(state("failed", null, 0, 0, 0));
    }, 30_000);
    try {
      const response = await boundary.request(url, abort.signal);
      if (!response.ok || !response.body)
        throw new Error("The thumbnail response is unavailable.");
      const reader = response.body.getReader();
      const chunks: ArrayBuffer[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (disposed || abort.signal.aborted || size > downloadBudget) {
            await reader.cancel();
            throw new Error(
              "The thumbnail exceeds its download budget or is no longer needed.",
            );
          }
          chunks.push(Uint8Array.from(value).buffer);
        }
      } finally {
        reader.releaseLock();
      }
      if (disposed || abort.signal.aborted) return;
      const blob = new Blob(chunks, {
        type:
          response.headers.get("content-type") ?? "application/octet-stream",
      });
      const content = await boundary.decode(blob, abort.signal);
      const estimatedBytes = content.width * content.height * 4;
      if (
        disposed ||
        abort.signal.aborted ||
        !Number.isFinite(estimatedBytes) ||
        estimatedBytes <= 0 ||
        estimatedBytes > decodedBudget
      ) {
        content.release();
        if (!disposed && !abort.signal.aborted)
          publish(state("failed", null, 0, 0, 0));
        return;
      }
      decoded = content;
      publish(state("ready", content.url, size, estimatedBytes, 0));
    } catch {
      if (!disposed && !abort.signal.aborted)
        publish(state("failed", null, 0, 0, 0));
    } finally {
      clearTimeout(timer);
      timer = undefined;
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start(url?: string | null) {
      if (disposed || !url || !boundary) return;
      publish(state("loading", null, 0, 0, 1));
      void load(url);
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      abort.abort();
      if (!decoded) snapshot = state("unavailable", null, 0, 0, 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      abort.abort();
      decoded?.release();
      decoded = null;
      snapshot = state("unavailable", null, 0, 0, 0);
      listeners.clear();
    },
  };
}
