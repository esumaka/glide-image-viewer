import { readImageDimensions } from "./image-dimensions";
import type { ImageMotionBoundary } from "./image-motion";
import {
  createNativeVideo,
  type VideoBoundary,
  type VideoSnapshot,
} from "./native-video";
import type { ViewerImage } from "./viewer-session";

export interface PreparedImage {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** Opaque originals may be rasterized asynchronously over a ready preview. */
  readonly decoding?: "deferred";
  release(): void;
}

export interface ThumbnailBoundary {
  request(url: string, signal: AbortSignal): Promise<Response>;
  decode(
    blob: Blob,
    signal: AbortSignal,
    cachedUrl?: string,
  ): Promise<PreparedImage>;
  prepareOriginal?(
    blob: Blob,
    signal: AbortSignal,
    cachedUrl?: string,
  ): Promise<PreparedImage>;
}

type ResourceStatus = "unavailable" | "loading" | "ready" | "failed";
export interface MediaLoadSnapshot {
  readonly status: ResourceStatus;
  readonly download: "idle" | "loading" | "ready" | "failed";
  readonly decode: "idle" | "loading" | "ready" | "deferred" | "failed";
  readonly retrying: boolean;
  readonly failure: "download" | "decode" | "timeout" | "budget" | null;
}
export interface MediaSnapshot {
  readonly video: VideoSnapshot;
  readonly status: ResourceStatus;
  readonly url: string | null;
  /** Undefined needs no underlay; null uses the placeholder while rasterizing. */
  readonly fallbackUrl: string | null | undefined;
  readonly display: "placeholder" | "thumbnail" | "original";
  readonly kind: "unknown" | "image" | "gif" | "video" | "no-file";
  readonly dimensions: {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly imageOperationsEnabled: boolean;
  readonly thumbnail: MediaLoadSnapshot;
  readonly original: MediaLoadSnapshot;
  readonly originalsPaused: boolean;
  readonly mainImages: readonly {
    readonly imageId: string;
    readonly url: string | null;
    readonly fallbackUrl: string | null | undefined;
    readonly width: number;
    readonly height: number;
  }[];
  readonly thumbnails: readonly {
    readonly imageId: string;
    readonly url: string | null;
    readonly status: ResourceStatus;
  }[];
  readonly resources: {
    readonly activeVideoPlayers: number;
    readonly thumbnailBytes: number;
    readonly thumbnailDecodedBytes: number;
    readonly originalBytes: number;
    readonly originalDecodedBytes: number;
    readonly currentOriginalOversized: boolean;
    readonly pendingRequests: number;
    readonly pendingDecodes: number;
    readonly pendingThumbnailRequests: number;
    readonly queuedThumbnailRequests: number;
    readonly pendingOriginalRequests: number;
    readonly queuedOriginalRequests: number;
    readonly pendingOriginalDecodes: number;
    readonly cachedThumbnails: number;
    readonly retainedOriginals: number;
  };
}

interface MediaDemand {
  readonly collectionVersion?: number;
  readonly current: ViewerImage | null;
  readonly thumbnails: readonly { image: ViewerImage; distance: number }[];
  readonly originals: readonly { image: ViewerImage; distance: number }[];
  readonly cachedImages: readonly ViewerImage[];
}

function sameDemand(previous: MediaDemand | undefined, next: MediaDemand) {
  return (
    previous?.collectionVersion === next.collectionVersion &&
    previous?.current === next.current &&
    (["thumbnails", "originals"] as const).every(
      (type) =>
        previous[type].length === next[type].length &&
        previous[type].every(
          (entry, index) =>
            entry.image === next[type][index]?.image &&
            entry.distance === next[type][index]?.distance,
        ),
    ) &&
    previous.cachedImages.length === next.cachedImages.length &&
    previous.cachedImages.every(
      (image, index) => image === next.cachedImages[index],
    )
  );
}

interface Resource {
  retainedAcrossRefresh?: boolean;
  fileId?: string;
  readonly key: string;
  readonly type: "thumbnail" | "original";
  imageIds: Set<string>;
  demanded: boolean;
  priority: number;
  distance: number;
  lastUsed: number;
  estimate: number;
  phase: "queued" | "download" | "waiting-decode" | "decode" | null;
  resumeDecode?: (granted: boolean) => void;
  url: string | null;
  state: MediaLoadSnapshot;
  content: PreparedImage | null;
  bytes: number;
  decodedBytes: number;
  blob: Blob | null;
  cachedUrl?: string;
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
const resource = (key: string, type: Resource["type"]): Resource => ({
  key,
  type,
  imageIds: new Set(),
  demanded: false,
  priority: 0,
  distance: 0,
  lastUsed: 0,
  estimate: 0,
  phase: null,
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

export function createMediaResources(
  boundary?: ThumbnailBoundary,
  videoBoundary?: VideoBoundary,
  frames?: Pick<ImageMotionBoundary, "requestFrame" | "cancelFrame">,
) {
  const listeners = new Set<() => void>();
  const resources = new Map<string, Resource>();
  const thumbnails = new Map<string, Resource>();
  const originals = new Map<string, Resource>();
  const files = new Map<string, string>();
  let visibleIds = new Set<string>();
  let image: ViewerImage | null = null;
  let stopped = false;
  let disposed = false;
  let originalsPaused = false;
  let filmstripActive = false;
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let progressDirty = false;
  let notificationFrame: number | undefined;
  let thumbnailItems: MediaSnapshot["thumbnails"] = Object.freeze([]);
  const video = createNativeVideo(videoBoundary, publish);
  let snapshot = state();
  let snapshotDirty = false;
  let lastDemand: MediaDemand | undefined;
  function readSnapshot() {
    if (snapshotDirty) {
      snapshotDirty = false;
      snapshot = state();
    }
    return snapshot;
  }
  let pumping = false;
  let activeOriginalDecodes = 0;
  let useOrder = 0;

  function state(): MediaSnapshot {
    const thumbnail = image ? thumbnails.get(image.id) : undefined;
    const original = image ? originals.get(image.id) : undefined;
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
      dimensions(original?.content?.width, original?.content?.height);
    const originalContent = originalsPaused ? null : original?.content;
    const content = originalContent ?? thumbnail?.content ?? null;
    const nextThumbnails = [...thumbnails]
      .filter(([, r]) => r.demanded)
      .map(([imageId, r]) =>
        Object.freeze({
          imageId,
          url: r.content?.url ?? null,
          status: r.state.status,
        }),
      );
    if (
      nextThumbnails.length !== thumbnailItems.length ||
      nextThumbnails.some((item, index) => {
        const previous = thumbnailItems[index];
        return (
          item.imageId !== previous?.imageId ||
          item.url !== previous?.url ||
          item.status !== previous?.status
        );
      })
    )
      thumbnailItems = Object.freeze(nextThumbnails);
    return Object.freeze({
      video: video.getSnapshot(),
      status: content
        ? "ready"
        : [thumbnail, original].some((r) => r?.state.status === "loading")
          ? "loading"
          : [thumbnail, original].some((r) => r?.state.status === "failed")
            ? "failed"
            : "unavailable",
      url: content?.url ?? null,
      fallbackUrl:
        originalContent?.decoding === "deferred"
          ? (thumbnail?.content?.url ?? null)
          : undefined,
      display: originalContent
        ? "original"
        : thumbnail?.content
          ? "thumbnail"
          : "placeholder",
      kind,
      dimensions: size,
      imageOperationsEnabled:
        content !== null &&
        size !== null &&
        (kind === "image" || kind === "gif"),
      thumbnail: thumbnail?.state ?? idle(),
      original: original?.state ?? idle(),
      originalsPaused,
      mainImages: Object.freeze(
        [...new Set([...originals.keys(), ...thumbnails.keys()])].flatMap(
          (imageId) => {
            const original = originals.get(imageId);
            const thumbnail = thumbnails.get(imageId);
            const content =
              (!originalsPaused && original?.demanded
                ? original.content
                : null) ?? (thumbnail?.demanded ? thumbnail.content : null);
            return content
              ? [
                  {
                    imageId,
                    url: content.url,
                    fallbackUrl:
                      content.decoding === "deferred"
                        ? (thumbnail?.content?.url ?? null)
                        : undefined,
                    width: content.width,
                    height: content.height,
                  },
                ]
              : [];
          },
        ),
      ),
      thumbnails: thumbnailItems,
      resources: Object.freeze({
        activeVideoPlayers: video.getSnapshot().active ? 1 : 0,
        thumbnailBytes: total("thumbnail", "bytes"),
        thumbnailDecodedBytes: total("thumbnail", "decodedBytes"),
        originalBytes: total("original", "bytes"),
        originalDecodedBytes: total("original", "decodedBytes"),
        currentOriginalOversized:
          (original?.decodedBytes ?? 0) > originalDecodedBudget,
        pendingRequests: [...resources.values()].filter(
          (r) => r.phase === "download",
        ).length,
        pendingDecodes: [...resources.values()].filter(
          (r) => r.phase === "decode",
        ).length,
        pendingThumbnailRequests: count("thumbnail", "download"),
        queuedThumbnailRequests: count("thumbnail", "queued"),
        pendingOriginalRequests: count("original", "download"),
        queuedOriginalRequests: count("original", "queued"),
        pendingOriginalDecodes: count("original", "decode"),
        cachedThumbnails: [...resources.values()].filter(
          (r) => r.type === "thumbnail" && r.content,
        ).length,
        retainedOriginals: [...resources.values()].filter(
          (r) => r.type === "original" && r.content,
        ).length,
      }),
    });
  }
  function total(type: Resource["type"], property: "bytes" | "decodedBytes") {
    return [...resources.values()]
      .filter((r) => r.type === type)
      .reduce((sum, r) => sum + r[property], 0);
  }
  function count(type: Resource["type"], phase: Resource["phase"]) {
    return [...resources.values()].filter(
      (r) => r.type === type && r.phase === phase,
    ).length;
  }
  function prioritize(r: Resource) {
    const visible =
      r.type === "thumbnail" &&
      [...r.imageIds].some((id) => visibleIds.has(id));
    r.priority = r.imageIds.has(image?.id ?? "")
      ? 0
      : visible
        ? 1
        : 2 + r.distance;
  }
  function cancelNotification() {
    if (notificationFrame !== undefined) frames?.cancelFrame(notificationFrame);
    notificationFrame = undefined;
  }
  function notify() {
    readSnapshot();
    cancelNotification();
    for (const listener of listeners) listener();
  }
  function publish(changed?: Resource) {
    progressDirty = false;
    snapshotDirty = true;
    // Accounting and cancellation remain synchronous. Only background presentation
    // waits for a frame; current loading must be observable before request/decode.
    if (frames && changed && !changed.imageIds.has(image?.id ?? "")) {
      notificationFrame ??= frames.requestFrame(() => {
        notificationFrame = undefined;
        if (!disposed && !stopped) notify();
      });
    } else notify();
  }
  function cancelProgress() {
    cancelNotification();
    if (progressTimer !== undefined) clearTimeout(progressTimer);
    progressTimer = undefined;
    progressDirty = false;
  }
  function publishProgress() {
    if (disposed || stopped) return;
    progressDirty = true;
    if (progressTimer !== undefined) return;
    progressTimer = setTimeout(() => {
      progressTimer = undefined;
      if (progressDirty && !disposed && !stopped) publish();
    }, 100);
  }
  function release(current: Resource) {
    if (current.timer !== undefined) clearTimeout(current.timer);
    current.timer = undefined;
    current.abort?.abort();
    current.abort = null;
    current.resumeDecode?.(false);
    current.resumeDecode = undefined;
    current.content?.release();
    current.content = null;
    current.bytes = 0;
    current.decodedBytes = 0;
    current.blob = null;
    current.cachedUrl = undefined;
    current.state = idle();
    current.phase = null;
  }
  function makeRoom(
    current: Resource,
    property: "bytes" | "decodedBytes",
    amount: number,
  ) {
    const budget =
      property === "bytes"
        ? thumbnailDownloadBudget
        : current.type === "thumbnail"
          ? thumbnailDecodedBudget
          : originalDecodedBudget;
    const isCurrent = current.imageIds.has(image?.id ?? "");
    if (current.type === "original" && isCurrent && amount > budget) {
      for (const other of resources.values())
        if (other !== current && other.type === "original") release(other);
    }
    const limit =
      current.type === "original" && isCurrent
        ? Math.max(budget, amount)
        : budget;
    if (amount > limit) return false;
    while (total(current.type, property) - current[property] + amount > limit) {
      const victim = [...resources.values()]
        .filter(
          (r) =>
            r !== current &&
            r.type === current.type &&
            r[property] > 0 &&
            !r.imageIds.has(image?.id ?? "") &&
            (!r.demanded || r.priority >= current.priority),
        )
        .sort(
          (a, b) =>
            Number(a.demanded) - Number(b.demanded) ||
            b.priority - a.priority ||
            a.lastUsed - b.lastUsed,
        )[0];
      if (!victim) return false;
      release(victim);
    }
    return true;
  }
  function pump() {
    if (pumping || disposed || stopped || !boundary) return;
    pumping = true;
    for (const type of ["thumbnail", "original"] as const) {
      if (type === "original" && originalsPaused) continue;
      const limit = type === "thumbnail" ? 4 : 2;
      while (count(type, "download") < limit) {
        const next = [...resources.values()]
          .filter(
            (r) =>
              r.type === type &&
              r.demanded &&
              r.phase === "queued" &&
              (type !== "thumbnail" || !filmstripActive || r.priority < 2),
          )
          .sort((a, b) => a.priority - b.priority)[0];
        if (!next || disposed || stopped) break;
        const currentOriginal = image ? originals.get(image.id) : undefined;
        if (
          type === "original" &&
          next !== currentOriginal &&
          (currentOriginal?.estimate ?? 0) > originalDecodedBudget
        ) {
          next.phase = null;
          continue;
        }
        if (type === "original" && next.estimate) {
          if (!makeRoom(next, "decodedBytes", next.estimate)) {
            next.phase = null;
            continue;
          }
          next.decodedBytes = next.estimate;
        }
        next.phase = "download";
        void load(next, next.state.retrying);
      }
      while (type === "thumbnail" || activeOriginalDecodes < 1) {
        const next = [...resources.values()]
          .filter(
            (r) =>
              r.type === type &&
              r.demanded &&
              r.phase === "waiting-decode" &&
              (type !== "thumbnail" || !filmstripActive || r.priority < 2),
          )
          .sort((a, b) => a.priority - b.priority)[0];
        if (!next || disposed || stopped) break;
        next.phase = "decode";
        if (type === "original") activeOriginalDecodes++;
        next.resumeDecode?.(true);
      }
    }
    pumping = false;
  }
  async function load(current: Resource, retrying = false) {
    if (disposed || stopped || !boundary || !current.url) return;
    const abort = new AbortController();
    let ownsDecodePermit = false;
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
      if (!current.content) current.decodedBytes = 0;
      current.phase = null;
      publish(current);
    };
    let lastProgress = Date.now();
    const checkTimeout = () => {
      current.timer = undefined;
      if (!valid()) return;
      const remaining = 30_000 - (Date.now() - lastProgress);
      if (remaining > 0) {
        current.timer = setTimeout(checkTimeout, remaining);
      } else {
        fail("timeout");
        abort.abort();
        pump();
        publish(current);
      }
    };
    const watch = () => {
      lastProgress = Date.now();
      current.timer ??= setTimeout(checkTimeout, 30_000);
    };
    current.state = Object.freeze({
      status: "loading",
      download: current.blob ? "ready" : "loading",
      decode: current.blob ? "loading" : "idle",
      retrying,
      failure: null,
    });
    publish(current);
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
        const chunks: BlobPart[] = [];
        let header = new Uint8Array(0);
        let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (!valid()) return;
            if (done) break;
            size += value.byteLength;
            if (
              current.type === "thumbnail" &&
              !makeRoom(current, "bytes", size)
            ) {
              await reader.cancel();
              throw new BudgetExceeded(
                "The thumbnail exceeds its download budget.",
              );
            }
            chunks.push(value);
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
            publishProgress();
            if (value.byteLength) watch();
          }
        } finally {
          abort.signal.removeEventListener("abort", cancelReader);
          reader.releaseLock();
        }
        if (!valid()) return;
        const hint = readImageDimensions(header);
        if (hint) {
          current.state = Object.freeze({
            ...current.state,
            download: "ready",
            decode: "loading",
          });
          const estimate = hint.width * hint.height * 4;
          if (!makeRoom(current, "decodedBytes", estimate))
            throw new BudgetExceeded(
              "The image exceeds its decoded pixel budget.",
            );
          current.decodedBytes = estimate;
          current.estimate = estimate;
        }
        current.blob = new Blob(chunks, {
          type:
            response.headers.get("content-type") ?? "application/octet-stream",
        });
        // Reuse immutable HTTP bytes in the browser image cache instead of
        // encoding a second, unrelated data URL. Other responses keep the blob.
        const cacheControl = response.headers.get("cache-control") ?? "";
        const directives = cacheControl.toLowerCase().split(/\s*,\s*/);
        const maxAge = directives.find((value) => value.startsWith("max-age="));
        current.cachedUrl =
          directives.includes("immutable") &&
          !directives.includes("no-store") &&
          !directives.some((value) => /^no-cache(?:=|$)/.test(value)) &&
          Number(maxAge?.slice("max-age=".length)) >
            Math.max(0, Number(response.headers.get("age") ?? 0))
            ? response.url || undefined
            : undefined;
        chunks.length = 0;
        current.state = Object.freeze({
          ...current.state,
          download: "ready",
          decode: "loading",
        });
      }
      if (!valid()) return;
      if (current.estimate) {
        if (!makeRoom(current, "decodedBytes", current.estimate))
          throw new BudgetExceeded(
            "The image exceeds its decoded pixel budget.",
          );
        current.decodedBytes = current.estimate;
      }
      if (current.timer !== undefined) clearTimeout(current.timer);
      current.timer = undefined;
      current.phase = "waiting-decode";
      let wake!: (granted: boolean) => void;
      const granted = await new Promise<boolean>((resolve) => {
        wake = resolve;
        current.resumeDecode = resolve;
        pump();
        publish(current);
      });
      ownsDecodePermit = granted && current.type === "original";
      if (current.resumeDecode === wake) current.resumeDecode = undefined;
      if (!valid()) return;
      watch();
      const content =
        current.type === "original" && boundary.prepareOriginal
          ? await boundary.prepareOriginal(
              current.blob,
              abort.signal,
              current.cachedUrl,
            )
          : await boundary.decode(
              current.blob,
              abort.signal,
              current.cachedUrl,
            );
      const estimate = content.width * content.height * 4;
      const validDimensions = dimensions(content.width, content.height);
      const fits =
        valid() &&
        validDimensions &&
        makeRoom(current, "decodedBytes", estimate);
      if (!fits) {
        content.release();
        if (valid()) {
          current.blob = null;
          fail(validDimensions ? "budget" : "decode");
        }
        return;
      }
      current.content = content;
      current.blob = null;
      current.decodedBytes = estimate;
      current.estimate = estimate;
      current.lastUsed = ++useOrder;
      current.state = Object.freeze({
        status: "ready",
        download: "ready",
        decode: content.decoding ?? "ready",
        retrying: false,
        failure: null,
      });
      current.phase = null;
    } catch (error) {
      if (valid()) fail(error instanceof BudgetExceeded ? "budget" : undefined);
    } finally {
      if (ownsDecodePermit) activeOriginalDecodes--;
      if (current.abort === abort) {
        if (current.timer !== undefined) clearTimeout(current.timer);
        current.timer = undefined;
      }
      pump();
      if (!disposed && !stopped) publish(current);
    }
  }
  return {
    attachVideoDisplay: video.attach,
    stopVideo(): "accepted" | "ignored" {
      if (!video.getSnapshot().active) return "ignored";
      video.stop();
      publish();
      return "accepted";
    },
    playVideo(): "accepted" | "ignored" {
      if (
        stopped ||
        disposed ||
        readSnapshot().kind !== "video" ||
        !image?.paths.image
      )
        return "ignored";
      return video.start(image.paths.image);
    },
    getSnapshot: readSnapshot,
    setVisibleMedia(imageIds: readonly string[]): "accepted" | "ignored" {
      if (disposed || stopped) return "ignored";
      const next = new Set(imageIds.filter((id) => thumbnails.has(id)));
      if (
        next.size === visibleIds.size &&
        [...next].every((id) => visibleIds.has(id))
      )
        return "ignored";
      visibleIds = next;
      for (const r of resources.values()) {
        prioritize(r);
        if ([...r.imageIds].some((id) => visibleIds.has(id)))
          r.lastUsed = ++useOrder;
      }
      pump();
      publish();
      return "accepted";
    },
    setFilmstripActive(active: boolean) {
      if (disposed || stopped || filmstripActive === active) return;
      filmstripActive = active;
      // Keep in-flight work. Only defer starting offscreen work until input settles.
      if (!active) pump();
    },
    setOriginalsPaused(paused: boolean): "accepted" | "ignored" {
      if (disposed || stopped || originalsPaused === paused) return "ignored";
      originalsPaused = paused;
      for (const r of resources.values()) {
        if (r.type !== "original" || !r.demanded) continue;
        if (paused && r.phase) release(r);
        else if (!paused && !r.content && r.state.status === "unavailable")
          r.phase = "queued";
      }
      pump();
      publish();
      return "accepted";
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setDemand(demand: MediaDemand) {
      if (disposed || stopped || sameDemand(lastDemand, demand)) return;
      if (
        lastDemand &&
        lastDemand.collectionVersion !== demand.collectionVersion
      ) {
        for (const r of resources.values())
          if (r.content) r.retainedAcrossRefresh = true;
      }
      // Store before notifying: observers can synchronously reenter the manager.
      lastDemand = demand;
      const changed = image?.id !== demand.current?.id;
      if (
        changed ||
        image?.paths.image !== demand.current?.paths.image ||
        image?.visual_files?.[0]?.id !== demand.current?.visual_files?.[0]?.id
      )
        video.stop();
      image = demand.current;
      const previousDemand = new Set(
        [...resources.values()].filter((r) => r.demanded).map((r) => r.key),
      );
      const cached = new Map(
        demand.cachedImages.map((image) => [image.id, image]),
      );
      const cachedIds = new Set(cached.keys());
      for (const candidate of [...demand.thumbnails, ...demand.originals]) {
        const nextFile = candidate.image.visual_files?.[0]?.id;
        const previous = files.get(candidate.image.id);
        if (previous && previous !== nextFile) {
          for (const [key, r] of resources)
            if (r.imageIds.has(candidate.image.id)) {
              release(r);
              resources.delete(key);
            }
        }
        if (nextFile) files.set(candidate.image.id, nextFile);
      }
      for (const id of files.keys()) if (!cachedIds.has(id)) files.delete(id);
      thumbnails.clear();
      originals.clear();
      for (const r of resources.values()) {
        r.demanded = false;
        for (const id of r.imageIds) {
          const owner = cached.get(id);
          if (
            (!owner && !r.retainedAcrossRefresh) ||
            (owner &&
              (r.type === "thumbnail"
                ? owner.paths.thumbnail
                : owner.paths.image) !== r.url)
          )
            r.imageIds.delete(id);
        }
      }
      for (const type of ["thumbnail", "original"] as const) {
        const targets = type === "thumbnail" ? thumbnails : originals;
        for (const { image: candidate, distance } of demand[
          type === "thumbnail" ? "thumbnails" : "originals"
        ]) {
          const main = candidate.visual_files?.[0];
          if (
            candidate.visual_files?.length === 0 ||
            (type === "original" &&
              (!main ||
                (main.__typename === "VideoFile" &&
                  main.video_codec !== "gif")))
          )
            continue;
          const url =
            type === "thumbnail"
              ? candidate.paths.thumbnail
              : candidate.paths.image;
          if (!url) continue;
          const key = JSON.stringify([type, url]);
          let r = resources.get(key);
          if (r && main?.id && r.fileId && r.fileId !== main.id) {
            release(r);
            resources.delete(key);
            r = undefined;
          }
          if (!r) {
            r = resource(key, type);
            r.url = url;
            r.phase = "queued";
            resources.set(key, r);
          } else if (
            (changed || !previousDemand.has(key)) &&
            !r.content &&
            !r.phase &&
            r.state.status === "unavailable"
          )
            r.phase = "queued";
          if (!r.demanded) r.distance = distance;
          if (main?.id) r.fileId = main.id;
          r.demanded = true;
          r.imageIds.add(candidate.id);
          prioritize(r);
          targets.set(candidate.id, r);
          const size = dimensions(main?.width, main?.height);
          r.estimate =
            type === "original" && size
              ? Math.max(r.estimate, size.width * size.height * 4)
              : r.estimate;
          if (candidate.id === image?.id) r.lastUsed = ++useOrder;
        }
      }
      for (const [key, r] of resources) {
        const oversizedNeighbor =
          r.type === "original" &&
          r.decodedBytes > originalDecodedBudget &&
          !r.imageIds.has(image?.id ?? "");
        if (oversizedNeighbor) release(r);
        if (
          (!r.demanded &&
            ((!r.retainedAcrossRefresh && r.type === "original") ||
              !r.content)) ||
          r.imageIds.size === 0
        ) {
          release(r);
          resources.delete(key);
        }
      }
      const originalResources = [...resources.values()].filter(
        (r) => r.type === "original",
      );
      const victims = originalResources
        .filter((r) => !r.demanded)
        .sort((a, b) => a.lastUsed - b.lastUsed);
      let excess = originalResources.length - 3;
      for (const victim of victims) {
        if (excess-- <= 0) break;
        release(victim);
        resources.delete(victim.key);
      }
      pump();
      publish();
    },
    stop(retained?: {
      readonly mainImageIds: readonly string[];
      readonly thumbnailIds: readonly string[];
    }) {
      stopped = true;
      cancelProgress();
      video.stop();
      for (const current of resources.values()) {
        if (retained) {
          const ids =
            current.type === "original"
              ? retained.mainImageIds
              : [...retained.mainImageIds, ...retained.thumbnailIds];
          if (!ids.some((id) => current.imageIds.has(id))) {
            release(current);
            current.demanded = false;
            continue;
          }
        }
        if (current.timer !== undefined) clearTimeout(current.timer);
        current.timer = undefined;
        current.abort?.abort();
        current.resumeDecode?.(false);
        current.resumeDecode = undefined;
        if (!current.content) {
          current.state = idle();
          current.bytes = 0;
          current.decodedBytes = 0;
          current.blob = null;
        }
        current.phase = null;
      }
      snapshotDirty = false;
      snapshot = state();
    },
    retry(target: "thumbnail" | "original" | "failed"): "accepted" | "ignored" {
      if (disposed || stopped || !boundary) return "ignored";
      const thumbnail = image ? thumbnails.get(image.id) : undefined;
      const original = image ? originals.get(image.id) : undefined;
      const failed = (
        target === "failed"
          ? [thumbnail, original]
          : [target === "thumbnail" ? thumbnail : original]
      ).filter(
        (current): current is Resource => current?.state.status === "failed",
      );
      if (!failed.length) return "ignored";
      for (const current of failed) {
        current.phase = "queued";
        current.state = Object.freeze({
          ...current.state,
          status: "loading",
          retrying: true,
          failure: null,
        });
      }
      pump();
      publish();
      return "accepted";
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelProgress();
      video.stop();
      for (const r of resources.values()) release(r);
      resources.clear();
      thumbnails.clear();
      originals.clear();
      files.clear();
      image = null;
      lastDemand = undefined;
      snapshotDirty = false;
      snapshot = state();
      listeners.clear();
    },
  };
}
