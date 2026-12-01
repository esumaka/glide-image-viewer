import type { ProgressDisplayTarget } from "../progress-motion";

/** Translates page panels and unscaled media controls from one shared timeline. */
export function createBrowserMainSwipeDisplay() {
  const nodes = new Map<number, HTMLElement>();
  let width = 0;
  let logical = 0;
  let rendered = 0;
  let feedback: HTMLElement | null = null;
  const transform = (coordinate: number, progress: number) =>
    `translate3d(${(coordinate - progress) * width}px, 0, 0)`;
  const display: ProgressDisplayTarget = {
    render(progress) {
      rendered = progress;
      for (const [coordinate, node] of nodes)
        node.style.transform = transform(coordinate, progress);
      if (feedback) feedback.style.transform = transform(logical, progress);
    },
    animate(spring, finish) {
      const effects: Animation[] = [];
      try {
        const animate = (node: HTMLElement, coordinate: number) => {
          if (
            !node.ownerDocument.defaultView?.CSS.supports(
              "animation-timing-function",
              spring.easing,
            )
          )
            throw new Error("linear() is unavailable.");
          effects.push(
            node.animate(
              [
                { transform: transform(coordinate, spring.low) },
                { transform: transform(coordinate, spring.high) },
              ],
              {
                duration: spring.duration,
                easing: spring.easing,
                fill: "both",
              },
            ),
          );
        };
        for (const [coordinate, node] of nodes) animate(node, coordinate);
        if (feedback) animate(feedback, logical);
        const clock = effects[0];
        if (!clock) throw new Error("Main swipe panels are unavailable.");
        clock.onfinish = finish;
        return {
          currentTime: () =>
            typeof clock.currentTime === "number" ? clock.currentTime : 0,
          cancel() {
            clock.onfinish = null;
            for (const effect of effects) effect.cancel();
          },
        };
      } catch (error) {
        for (const effect of effects) effect.cancel();
        throw error;
      }
    },
  };
  return {
    display,
    configure(canvasWidth: number, coordinate: number) {
      width = canvasWidth;
      logical = coordinate;
      display.render(rendered);
    },
    register(coordinate: number, node: HTMLElement | null) {
      if (node) {
        nodes.set(coordinate, node);
        node.style.transform = transform(coordinate, rendered);
      } else nodes.delete(coordinate);
    },
    feedback(node: HTMLElement | null) {
      feedback = node;
      if (node) node.style.transform = transform(logical, rendered);
    },
  };
}
