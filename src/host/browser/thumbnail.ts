import type {
  PreparedImage,
  ThumbnailBoundary,
} from "../../viewer/media/resources";

const emptyImageUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWJiYGBgAAAAAP//XRcpzQAAAAZJREFUAwAADwADJDd96QAAAABJRU5ErkJggg==";

export function createBrowserThumbnailBoundary(
  document: Document,
): ThumbnailBoundary {
  function prepare(
    blob: Blob,
    signal: AbortSignal,
    cachedUrl?: string,
    original = false,
  ): Promise<PreparedImage> {
    const source = cachedUrl ? new URL(cachedUrl, document.baseURI) : null;
    const reusable =
      source &&
      /^https?:$/.test(source.protocol) &&
      source.origin === document.location.origin
        ? source.href
        : null;
    // decode() eagerly uploads full-size pixels on some GPUs. Opaque JPEGs
    // can instead paint asynchronously over their already decoded thumbnail.
    const deferred = original && !!reusable && blob.type === "image/jpeg";
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      const image = document.createElement("img");
      let released = false;
      function release() {
        if (released) return;
        released = true;
        // A broken-image fallback can stay rooted in Blink's viewport listeners.
        image.src = emptyImageUrl;
      }
      function detach() {
        image.onload = null;
        image.onerror = null;
        reader.onload = null;
        reader.onerror = null;
        signal.removeEventListener("abort", onAbort);
      }
      function onAbort() {
        detach();
        if (reader.readyState === FileReader.LOADING) reader.abort();
        release();
        reject(new DOMException("Image loading was cancelled.", "AbortError"));
      }
      function complete() {
        if (released || signal.aborted) return;
        detach();
        resolve({
          url: image.src,
          width: image.naturalWidth,
          height: image.naturalHeight,
          decoding: deferred ? "deferred" : undefined,
          release,
        });
      }
      function fail() {
        detach();
        release();
        reject(new Error("The image could not be decoded."));
      }
      image.onload = () => {
        if (deferred || typeof image.decode !== "function") {
          complete();
          return;
        }
        try {
          void image.decode().then(complete, fail);
        } catch {
          fail();
        }
      };
      image.onerror = fail;
      reader.onload = () => {
        if (typeof reader.result !== "string") {
          onAbort();
          return;
        }
        // Stash 0.32 allows data: image sources but excludes blob: sources.
        image.src = reader.result;
      };
      reader.onerror = () => {
        detach();
        release();
        reject(new Error("The image could not be read."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      // Use the same-origin cache populated by request(). Unlike a data URL,
      // this also shares decoded images with Stash and later display nodes.
      image.decoding = "async";
      if (reusable) image.src = reusable;
      else reader.readAsDataURL(blob);
    });
  }
  return {
    request: (url, signal) =>
      fetch(url, { signal, credentials: "same-origin" }),
    decode: (blob, signal, cachedUrl) => prepare(blob, signal, cachedUrl),
    prepareOriginal: (blob, signal, cachedUrl) =>
      prepare(blob, signal, cachedUrl, true),
  };
}
