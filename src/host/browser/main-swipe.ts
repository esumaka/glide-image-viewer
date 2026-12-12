import type { ProgressDisplayTarget } from "../../viewer/interaction/progress";
import type { Spring } from "../../viewer/interaction/spring";

/** Translates page panels and unscaled media controls from one shared timeline. */
export function createBrowserMainSwipeDisplay() {
  const nodes = new Map<number, HTMLElement>();
  let width = 0;
  let logical = 0;
  let rendered = 0;
  let feedback: HTMLElement | null = null;
  let overlay: HTMLElement | null = null;
  let active: {
    spring: Spring;
    effects: Map<HTMLElement, Animation>;
    clock: Animation;
  } | null = null;
  const start = (node: HTMLElement, coordinate: number, spring: Spring) => {
    if (
      !node.ownerDocument.defaultView?.CSS.supports(
        "animation-timing-function",
        spring.easing,
      )
    )
      throw new Error("linear() is unavailable.");
    const animation = node.animate(
      [
        { transform: transform(coordinate, spring.low) },
        { transform: transform(coordinate, spring.high) },
      ],
      { duration: spring.duration, easing: spring.easing, fill: "both" },
    );
    animation.startTime = node.ownerDocument.timeline.currentTime;
    return animation;
  };
  const transform = (coordinate: number, progress: number) =>
    `translate3d(${(coordinate - progress) * width}px, 0, 0)`;
  const display: ProgressDisplayTarget = {
    render(progress) {
      rendered = progress;
      for (const [coordinate, node] of nodes)
        node.style.transform = transform(coordinate, progress);
      if (feedback) feedback.style.transform = transform(logical, progress);
      if (overlay) overlay.style.transform = transform(logical, progress);
    },
    animate(spring, finish) {
      const effects = new Map<HTMLElement, Animation>();
      try {
        for (const [coordinate, node] of nodes)
          effects.set(node, start(node, coordinate, spring));
        if (feedback) effects.set(feedback, start(feedback, logical, spring));
        if (overlay) effects.set(overlay, start(overlay, logical, spring));
        // Feedback stays mounted while the finite page window moves.
        const clock =
          (feedback ? effects.get(feedback) : null) ??
          effects.values().next().value;
        if (!clock) throw new Error("Main swipe panels are unavailable.");
        const running = { spring, effects, clock };
        active = running;
        clock.onfinish = finish;
        return {
          currentTime: () =>
            typeof clock.currentTime === "number" ? clock.currentTime : 0,
          cancel() {
            clock.onfinish = null;
            for (const effect of effects.values()) effect.cancel();
            effects.clear();
            if (active === running) active = null;
          },
        };
      } catch (error) {
        for (const effect of effects.values()) effect.cancel();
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
        if (active && !active.effects.has(node)) {
          const effect = start(node, coordinate, active.spring);
          effect.startTime = active.clock.startTime;
          active.effects.set(node, effect);
        }
      } else {
        const previous = nodes.get(coordinate);
        if (previous && active) {
          const effect = active.effects.get(previous);
          if (effect !== active.clock) {
            effect?.cancel();
            active.effects.delete(previous);
          }
        }
        nodes.delete(coordinate);
      }
    },
    feedback(node: HTMLElement | null) {
      feedback = node;
      if (node) node.style.transform = transform(logical, rendered);
    },
    overlay(node: HTMLElement | null) {
      overlay = node;
      if (node) node.style.transform = transform(logical, rendered);
    },
  };
}
