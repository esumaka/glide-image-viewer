import type { ProgressDisplayTarget } from "../../viewer/interaction/progress";

export function createBrowserCloseDisplay(
  node: HTMLElement,
  reducedMotion: () => boolean,
): ProgressDisplayTarget {
  const targets = () => [
    {
      selector: ".glide-main-canvas",
      x: 0,
      y: node.ownerDocument.defaultView?.innerHeight ?? 0,
      main: true,
    },
    { selector: ".glide-viewer-backdrop", x: 0, y: 0 },
    { selector: ".glide-information-panel", fadeOnly: true },
    { selector: ".glide-top-toolbar-wrapper", x: 0, y: -10 },
    { selector: ".glide-nav-left", x: -10, y: 0 },
    { selector: ".glide-nav-right", x: 10, y: 0 },
    { selector: ".glide-filmstrip", x: 0, y: 10 },
  ];
  const style = (
    target: ReturnType<typeof targets>[number],
    progress: number,
  ) => ({
    opacity: String(1 - progress),
    ...("fadeOnly" in target
      ? {}
      : {
          transform: `translate3d(${target.x * progress}px, ${target.y * progress}px, 0)${target.main ? ` scale(${reducedMotion() ? 1 : 1 - 0.5 * progress})` : ""}`,
        }),
  });
  return {
    render(progress) {
      node.classList.toggle("glide-close-motion", progress !== 0);
      for (const target of targets()) {
        const element = node.querySelector<HTMLElement>(target.selector);
        if (!element) continue;
        const values = style(target, progress);
        element.style.opacity = progress === 0 ? "" : values.opacity;
        if (values.transform !== undefined)
          element.style.transform = progress === 0 ? "" : values.transform;
      }
    },
    animate(spring, finish) {
      if (
        !node.ownerDocument.defaultView?.CSS?.supports(
          "animation-timing-function",
          spring.easing,
        )
      )
        throw new Error("Close animations are unavailable.");
      const effects: Animation[] = [];
      const startTime = node.ownerDocument.timeline.currentTime;
      node.classList.add("glide-close-motion");
      try {
        for (const target of targets()) {
          const element = node.querySelector<HTMLElement>(target.selector);
          if (!element || element.hidden) continue;
          const effect = element.animate(
            [style(target, spring.low), style(target, spring.high)],
            {
              duration: spring.duration,
              easing: spring.easing,
              fill: "both",
            },
          );
          effect.startTime = startTime;
          effects.push(effect);
        }
        const clock = effects[0];
        if (!clock)
          throw new Error("Close presentation targets are unavailable.");
        clock.onfinish = finish;
        clock.oncancel = finish;
        return {
          currentTime: () =>
            typeof clock.currentTime === "number" ? clock.currentTime : 0,
          cancel() {
            clock.onfinish = null;
            clock.oncancel = null;
            for (const effect of effects) effect.cancel();
          },
        };
      } catch (error) {
        for (const effect of effects) effect.cancel();
        throw error;
      }
    },
  };
}
