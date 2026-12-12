import type {
  VideoBoundary,
  VideoEvent,
} from "../../viewer/media/native-video";

/** The media owner creates this adapter only after an explicit user action. */
export function createBrowserVideoBoundary(document: Document): VideoBoundary {
  return {
    create(url, report) {
      const video = document.createElement("video");
      video.className = "glide-native-video";
      video.controls = true;
      video.playsInline = true;
      video.preload = "auto";
      const diagnosisAbort = new AbortController();
      let released = false;
      let diagnosis: Promise<boolean> | undefined;
      const unsupported = () => {
        // Chromium also reports HTTP failures as MEDIA_ERR_SRC_NOT_SUPPORTED.
        // Check source availability without consuming the video body.
        const request =
          document.defaultView?.fetch?.bind(document.defaultView) ??
          globalThis.fetch;
        diagnosis ??= request(url, {
          method: "HEAD",
          signal: diagnosisAbort.signal,
          cache: "no-store",
        })
          .then(async (response) => {
            // Stash versions with GET-only media routes reject HEAD.
            if (response.status !== 405 && response.status !== 501)
              return response.ok;
            const ranged = await request(url, {
              headers: { Range: "bytes=0-0" },
              signal: diagnosisAbort.signal,
              cache: "no-store",
            });
            await ranged.body?.cancel();
            return ranged.ok;
          })
          .catch(() => false);
        return diagnosis;
      };
      const handlers = new Map<string, () => void>();
      const listen = (type: string, event: () => VideoEvent) => {
        const handler = () => report(event());
        handlers.set(type, handler);
        video.addEventListener(type, handler);
      };
      for (const type of [
        "play",
        "playing",
        "pause",
        "ended",
        "waiting",
      ] as const)
        listen(type, () => ({ type }));
      listen("timeupdate", () => ({
        type: "timeupdate",
        value: video.currentTime,
      }));
      listen("progress", () => ({
        type: "progress",
        value: video.buffered.length
          ? video.buffered.end(video.buffered.length - 1)
          : 0,
      }));
      const onError = async () => {
        const rejected = video.error?.code === 4 ? await unsupported() : false;
        if (!released) report({ type: "error", unsupported: rejected });
      };
      handlers.set("error", onError);
      video.addEventListener("error", onError);
      video.src = url;
      return {
        mount(target) {
          target.append(video);
        },
        async play() {
          try {
            await video.play();
          } catch (error) {
            if (
              typeof error === "object" &&
              error !== null &&
              "name" in error &&
              error.name === "NotSupportedError"
            ) {
              const failure = new Error(
                "The native video source is unavailable.",
              );
              if (await unsupported()) failure.name = "NotSupportedError";
              throw failure;
            }
            throw error;
          }
        },
        release() {
          released = true;
          diagnosisAbort.abort();
          for (const [type, handler] of handlers)
            video.removeEventListener(type, handler);
          handlers.clear();
          video.pause();
          video.removeAttribute("src");
          video.load();
          video.remove();
        },
      };
    },
  };
}
