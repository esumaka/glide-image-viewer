import type { VideoBoundary, VideoEvent } from "../native-video";

/** The media owner creates this adapter only after an explicit user action. */
export function createBrowserVideoBoundary(document: Document): VideoBoundary {
  return {
    create(url, report) {
      const video = document.createElement("video");
      video.className = "glide-native-video";
      video.controls = true;
      video.playsInline = true;
      video.preload = "auto";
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
      listen("error", () => ({
        type: "error",
        unsupported: video.error?.code === 4,
      }));
      video.src = url;
      return {
        mount(target) {
          target.append(video);
        },
        play: () => video.play(),
        release() {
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
