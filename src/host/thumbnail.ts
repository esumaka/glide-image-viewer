import type { ThumbnailBoundary } from "../media-resources";

const emptyImageUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWJiYGBgAAAAAP//XRcpzQAAAAZJREFUAwAADwADJDd96QAAAABJRU5ErkJggg==";

export function createBrowserThumbnailBoundary(
  document: Document,
): ThumbnailBoundary {
  return {
    request: (url, signal) =>
      fetch(url, { signal, credentials: "same-origin" }),
    decode(blob, signal) {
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
          reject(
            new DOMException("Image loading was cancelled.", "AbortError"),
          );
        }
        function complete() {
          if (released || signal.aborted) return;
          detach();
          resolve({
            url: image.src,
            width: image.naturalWidth,
            height: image.naturalHeight,
            release,
          });
        }
        function fail() {
          detach();
          release();
          reject(new Error("The image could not be decoded."));
        }
        image.onload = () => {
          if (typeof image.decode !== "function") {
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
        reader.readAsDataURL(blob);
      });
    },
  };
}
