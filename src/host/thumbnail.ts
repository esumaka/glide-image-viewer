import type { ThumbnailBoundary } from "../media-resources";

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
          image.removeAttribute("src");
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
            new DOMException("Thumbnail loading was cancelled.", "AbortError"),
          );
        }
        image.onload = () => {
          detach();
          resolve({
            url: image.src,
            width: image.naturalWidth,
            height: image.naturalHeight,
            release,
          });
        };
        image.onerror = () => {
          detach();
          release();
          reject(new Error("The thumbnail could not be decoded."));
        };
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
          reject(new Error("The thumbnail could not be read."));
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
