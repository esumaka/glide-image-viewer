import { readImageDimensions } from "./image-dimensions";
import type { ViewerImage } from "./viewer-session";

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

type ResourceStatus = "unavailable" | "loading" | "ready" | "failed";
export interface MediaLoadSnapshot {
  readonly status: ResourceStatus;
  readonly download: "idle" | "loading" | "ready" | "failed";
  readonly decode: "idle" | "loading" | "ready" | "failed";
  readonly retrying: boolean;
  readonly failure: "download" | "decode" | "timeout" | "budget" | null;
}
export interface MediaSnapshot {
  readonly status: ResourceStatus;
  readonly url: string | null;
  readonly display: "placeholder" | "thumbnail" | "original";
  readonly kind: "unknown" | "image" | "gif" | "video" | "no-file";
  readonly dimensions: {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly imageOperationsEnabled: boolean;
  readonly thumbnail: MediaLoadSnapshot;
  readonly original: MediaLoadSnapshot;
  readonly resources: {
    readonly thumbnailBytes: number;
    readonly thumbnailDecodedBytes: number;
    readonly originalBytes: number;
    readonly originalDecodedBytes: number;
    readonly currentOriginalOversized: boolean;
    readonly pendingRequests: number;
    readonly pendingDecodes: number;
  };
}

interface Resource {
  url: string | null;
  state: MediaLoadSnapshot;
  content: DecodedThumbnail | null;
  bytes: number;
  decodedBytes: number;
  blob: Blob | null;
  abort: AbortController | null;
  timer?: ReturnType<typeof setTimeout>;
}

const thumbnailDownloadBudget = 32 * 1024 * 1024;
const thumbnailDecodedBudget = 64 * 1024 * 1024;
const originalDecodedBudget = 512 * 1024 * 1024;
const idle = (): MediaLoadSnapshot =>
  Object.freeze({
    status: "unavailable",
    download: "idle",
    decode: "idle",
    retrying: false,
    failure: null,
  });
const resource = (): Resource => ({
  url: null,
  state: idle(),
  content: null,
  bytes: 0,
  decodedBytes: 0,
  blob: null,
  abort: null,
});
class BudgetExceeded extends Error {}
function dimensions(width?: number, height?: number) {
  return width &&
    height &&
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0 &&
    Number.isSafeInteger(width * height * 4)
    ? Object.freeze({ width, height })
    : null;
}

export function createMediaResources(boundary?: ThumbnailBoundary) {
  const listeners = new Set<() => void>();
  const thumbnail = resource();
  const original = resource();
  let image: ViewerImage | null = null;
  let stopped = false;
  let disposed = false;
  let snapshot = state();

  function state(): MediaSnapshot {
    const main = image?.visual_files?.[0];
    const kind: MediaSnapshot["kind"] =
      image?.visual_files?.length === 0
        ? "no-file"
        : main?.__typename === "VideoFile"
          ? main.video_codec === "gif"
            ? "gif"
            : "video"
          : main
            ? "image"
            : "unknown";
    const size =
      dimensions(main?.width, main?.height) ??
      dimensions(original.content?.width, original.content?.height);
    const content = original.content ?? thumbnail.content;
    return Object.freeze({
      status: content
        ? "ready"
        : [thumbnail, original].some((r) => r.state.status === "loading")
          ? "loading"
          : [thumbnail, original].some((r) => r.state.status === "failed")
            ? "failed"
            : "unavailable",
      url: content?.url ?? null,
      display: original.content
        ? "original"
        : thumbnail.content
          ? "thumbnail"
          : "placeholder",
      kind,
      dimensions: size,
      imageOperationsEnabled:
        content !== null &&
        size !== null &&
        (kind === "image" || kind === "gif"),
      thumbnail: thumbnail.state,
      original: original.state,
      resources: Object.freeze({
        thumbnailBytes: thumbnail.bytes,
        thumbnailDecodedBytes: thumbnail.decodedBytes,
        originalBytes: original.bytes,
        originalDecodedBytes: original.decodedBytes,
        currentOriginalOversized: original.decodedBytes > originalDecodedBudget,
        pendingRequests: [thumbnail, original].filter(
          (r) => r.state.download === "loading",
        ).length,
        pendingDecodes: [thumbnail, original].filter(
          (r) => r.state.decode === "loading",
        ).length,
      }),
    });
  }
  function publish() {
    snapshot = state();
    for (const listener of listeners) listener();
  }
  function release(current: Resource) {
    clearTimeout(current.timer);
    current.abort?.abort();
    current.abort = null;
    current.content?.release();
    current.content = null;
    current.bytes = 0;
    current.decodedBytes = 0;
    current.blob = null;
    current.state = idle();
  }
  async function load(current: Resource, retrying = false) {
    if (disposed || stopped || !boundary || !current.url) return;
    const abort = new AbortController();
    current.abort = abort;
    const valid = () =>
      !disposed && !stopped && current.abort === abort && !abort.signal.aborted;
    const fail = (
      failure: MediaLoadSnapshot["failure"] = current.state.decode === "loading"
        ? "decode"
        : "download",
    ) => {
      current.state = Object.freeze({
        ...current.state,
        status: "failed",
        retrying: false,
        failure,
        [current.state.decode === "loading" ? "decode" : "download"]: "failed",
      });
      if (!current.blob) current.bytes = 0;
      publish();
    };
    const watch = () => {
      clearTimeout(current.timer);
      current.timer = setTimeout(() => {
        if (!valid()) return;
        fail("timeout");
        abort.abort();
      }, 30_000);
    };
    current.state = Object.freeze({
      status: "loading",
      download: current.blob ? "ready" : "loading",
      decode: current.blob ? "loading" : "idle",
      retrying,
      failure: null,
    });
    publish();
    if (!valid()) return;
    watch();
    try {
      if (!current.blob) {
        const response = await boundary.request(current.url, abort.signal);
        if (!valid()) {
          await response.body?.cancel().catch(() => {});
          return;
        }
        if (!response.ok || !response.body)
          throw new Error("The media response is unavailable.");
        const reader = response.body.getReader();
        const cancelReader = () => {
          void reader.cancel().catch(() => {});
        };
        abort.signal.addEventListener("abort", cancelReader, { once: true });
        const chunks: ArrayBuffer[] = [];
        let header = new Uint8Array(0);
        let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (!valid()) return;
            if (done) break;
            size += value.byteLength;
            if (current === thumbnail && size > thumbnailDownloadBudget) {
              await reader.cancel();
              throw new BudgetExceeded(
                "The thumbnail exceeds its download budget.",
              );
            }
            chunks.push(Uint8Array.from(value).buffer);
            if (header.length < 256 * 1024) {
              const next = new Uint8Array(
                Math.min(256 * 1024, header.length + value.length),
              );
              next.set(header);
              next.set(
                value.subarray(0, next.length - header.length),
                header.length,
              );
              header = next;
            }
            current.bytes = size;
            if (value.byteLength) watch();
          }
        } finally {
          abort.signal.removeEventListener("abort", cancelReader);
          reader.releaseLock();
        }
        if (!valid()) return;
        const hint = readImageDimensions(header);
        if (
          current === thumbnail &&
          hint &&
          hint.width * hint.height * 4 > thumbnailDecodedBudget
        ) {
          current.state = Object.freeze({
            ...current.state,
            download: "ready",
            decode: "loading",
          });
          throw new BudgetExceeded(
            "The thumbnail exceeds its decoded pixel budget.",
          );
        }
        current.blob = new Blob(chunks, {
          type:
            response.headers.get("content-type") ?? "application/octet-stream",
        });
        chunks.length = 0;
        current.state = Object.freeze({
          ...current.state,
          download: "ready",
          decode: "loading",
        });
        publish();
      }
      if (!valid()) return;
      const content = await boundary.decode(current.blob, abort.signal);
      const estimate = content.width * content.height * 4;
      if (
        !valid() ||
        !dimensions(content.width, content.height) ||
        (current === thumbnail && estimate > thumbnailDecodedBudget)
      ) {
        content.release();
        if (valid()) {
          current.blob = null;
          fail(estimate > thumbnailDecodedBudget ? "budget" : "decode");
        }
        return;
      }
      current.content = content;
      current.blob = null;
      current.decodedBytes = estimate;
      current.state = Object.freeze({
        status: "ready",
        download: "ready",
        decode: "ready",
        retrying: false,
        failure: null,
      });
      publish();
    } catch (error) {
      if (valid()) fail(error instanceof BudgetExceeded ? "budget" : undefined);
    } finally {
      if (current.abort === abort) {
        clearTimeout(current.timer);
        current.timer = undefined;
      }
    }
  }
  function demand(
    current: Resource,
    url?: string | null,
    replacedFile = false,
  ) {
    if (!replacedFile && current.url === (url ?? null)) return;
    release(current);
    current.url = url ?? null;
    if (url && boundary) void load(current);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start(next?: ViewerImage | null) {
      if (disposed || stopped) return;
      const previousFile = image?.visual_files?.[0]?.id;
      const replacedFile =
        !!previousFile && previousFile !== next?.visual_files?.[0]?.id;
      image = next ?? null;
      demand(
        thumbnail,
        image?.visual_files?.length === 0 ? null : image?.paths.thumbnail,
        replacedFile,
      );
      const main = image?.visual_files?.[0];
      const video =
        main?.__typename === "VideoFile" && main.video_codec !== "gif";
      demand(
        original,
        main && !video ? image?.paths.image : null,
        replacedFile,
      );
      publish();
    },
    stop() {
      stopped = true;
      for (const current of [thumbnail, original]) {
        clearTimeout(current.timer);
        current.abort?.abort();
        if (!current.content) {
          current.state = idle();
          current.bytes = 0;
          current.blob = null;
        }
      }
      snapshot = state();
    },
    retry(target: "thumbnail" | "original" | "failed"): "accepted" | "ignored" {
      if (disposed || stopped || !boundary) return "ignored";
      const failed = (
        target === "failed"
          ? [thumbnail, original]
          : [target === "thumbnail" ? thumbnail : original]
      ).filter((current) => current.state.status === "failed");
      if (!failed.length) return "ignored";
      for (const current of failed) void load(current, true);
      return "accepted";
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      release(thumbnail);
      release(original);
      image = null;
      snapshot = state();
      listeners.clear();
    },
  };
}
