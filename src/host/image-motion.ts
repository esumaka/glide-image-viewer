import type {
  ImageDisplayTarget,
  ImageMotionBoundary,
  ImagePresentation,
} from "../image-motion";

export function createBrowserImageMotionBoundary(
  document: Document,
): ImageMotionBoundary {
  const window = document.defaultView;
  if (!window) throw new Error("The image motion window is unavailable.");
  const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  return {
    now: () => window.performance.now(),
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
    reducedMotion: () => preference?.matches ?? false,
    subscribeInterruption(listener) {
      const visibility = () => {
        if (document.hidden) listener();
      };
      window.addEventListener("blur", listener);
      window.addEventListener("resize", listener);
      document.addEventListener("visibilitychange", visibility);
      preference?.addEventListener("change", listener);
      return () => {
        window.removeEventListener("blur", listener);
        window.removeEventListener("resize", listener);
        document.removeEventListener("visibilitychange", visibility);
        preference?.removeEventListener("change", listener);
      };
    },
  };
}

export function createBrowserImageDisplayTarget(
  node: HTMLImageElement,
): ImageDisplayTarget {
  const transform = (pose: ImagePresentation) =>
    `translate(-50%, -50%) translate3d(${pose.offset.x}px, ${pose.offset.y}px, 0) rotate(${pose.rotation}deg) scale(${pose.zoom})`;
  return {
    animate:
      typeof node.animate === "function"
        ? (from, to, finish) => {
            const animation = node.animate(
              [{ transform: transform(from) }, { transform: transform(to) }],
              {
                duration: 180,
                easing:
                  "cubic-bezier(0.3333333333333333, 1, 0.6666666666666666, 1)",
                fill: "both",
              },
            );
            // Start on the current frame, including repeated input within rAF.
            animation.startTime =
              node.ownerDocument.timeline?.currentTime ?? null;
            animation.onfinish = finish;
            return {
              currentTime: () =>
                typeof animation.currentTime === "number"
                  ? animation.currentTime
                  : 0,
              cancel() {
                animation.onfinish = null;
                animation.cancel();
              },
            };
          }
        : undefined,
    render(pose) {
      if (!pose) {
        for (const property of [
          "position",
          "left",
          "top",
          "width",
          "height",
          "max-width",
          "max-height",
          "transform",
        ])
          node.style.removeProperty(property);
        return;
      }
      node.style.position = "absolute";
      node.style.left = "50%";
      node.style.top = "50%";
      node.style.width = `${pose.width}px`;
      node.style.height = `${pose.height}px`;
      node.style.maxWidth = "none";
      node.style.maxHeight = "none";
      node.style.transform = transform(pose);
    },
  };
}
