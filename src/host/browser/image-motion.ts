import type {
  ImageDisplayTarget,
  ImageMotionBoundary,
  ImagePresentation,
} from "../../viewer/image/motion";

type RenderedPose = {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly rotation: number;
  readonly x: number;
  readonly y: number;
};

const renderedPoses = new WeakMap<HTMLImageElement, RenderedPose | null>();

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
      document.addEventListener("visibilitychange", visibility);
      preference?.addEventListener("change", listener);
      return () => {
        window.removeEventListener("blur", listener);
        document.removeEventListener("visibilitychange", visibility);
        preference?.removeEventListener("change", listener);
      };
    },
  };
}

export function createBrowserImageDisplayTarget(
  node: HTMLImageElement,
  preview?: HTMLImageElement | null,
): ImageDisplayTarget {
  if (preview) {
    const foreground = createBrowserImageDisplayTarget(node);
    const background = createBrowserImageDisplayTarget(preview);
    return {
      render(pose) {
        background.render(pose);
        foreground.render(pose);
      },
      animate: foreground.animate
        ? (from, to, finish) => {
            const behind = background.animate?.(from, to, () => {});
            try {
              const front = foreground.animate?.(from, to, finish);
              if (!front) throw new Error("Image animation is unavailable.");
              return {
                currentTime: front.currentTime,
                cancel() {
                  behind?.cancel();
                  front.cancel();
                },
              };
            } catch (error) {
              behind?.cancel();
              throw error;
            }
          }
        : undefined,
    };
  }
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
            // Let playback resolve the start time after an idle timeline resumes.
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
      const previous = renderedPoses.get(node);
      if (
        renderedPoses.has(node) &&
        (pose === null
          ? previous === null
          : previous != null &&
            previous.width === pose.width &&
            previous.height === pose.height &&
            previous.zoom === pose.zoom &&
            previous.rotation === pose.rotation &&
            previous.x === pose.offset.x &&
            previous.y === pose.offset.y)
      )
        return;
      renderedPoses.set(
        node,
        pose
          ? {
              width: pose.width,
              height: pose.height,
              zoom: pose.zoom,
              rotation: pose.rotation,
              x: pose.offset.x,
              y: pose.offset.y,
            }
          : null,
      );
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
