import type { FilmstripDisplayTarget, FilmstripItem } from "../filmstrip";
import type { Spring } from "../spring";

const transform = (item: FilmstripItem) =>
  `translate3d(${item.x}px, ${item.y}px, 0)`;
const properties = (item: FilmstripItem) => ({
  transform: transform(item),
  width: `${item.width}px`,
  opacity: String(item.opacity),
});

/** React registers nodes; this adapter alone writes their animated properties. */
export function createBrowserFilmstripDisplay() {
  const nodes = new Map<number, HTMLButtonElement>();
  let rendered = new Map<number, FilmstripItem>();
  let active: {
    from: Map<number, FilmstripItem>;
    to: Map<number, FilmstripItem>;
    effects: Map<number, Animation>;
    clock: Animation;
  } | null = null;
  let progress: {
    frames: Parameters<
      NonNullable<FilmstripDisplayTarget["animateProgress"]>
    >[0];
    spring: Spring;
    effects: Map<number, Animation>;
    clock: Animation;
    itemAt?: (position: number, offset: number) => FilmstripItem;
  } | null = null;
  const startProgress = (
    node: HTMLButtonElement,
    item: FilmstripItem,
    frames: Parameters<
      NonNullable<FilmstripDisplayTarget["animateProgress"]>
    >[0],
    spring: Spring,
    itemAt?: (position: number, offset: number) => FilmstripItem,
  ) => {
    if (
      !node.ownerDocument.defaultView?.CSS.supports(
        "animation-timing-function",
        spring.easing,
      )
    )
      throw new Error("linear() is unavailable.");
    const animation = node.animate(
      frames.map((frame) => ({
        ...properties(
          itemAt?.(item.position, frame.offset) ??
            frame.items.find((value) => value.position === item.position) ??
            item,
        ),
        offset: frame.offset,
      })),
      { duration: spring.duration, easing: spring.easing, fill: "both" },
    );
    animation.startTime = node.ownerDocument.timeline.currentTime;
    return animation;
  };
  const paint = (node: HTMLButtonElement, item: FilmstripItem) => {
    Object.assign(node.style, properties(item));
  };
  const start = (
    node: HTMLButtonElement,
    from: FilmstripItem,
    to: FilmstripItem,
  ) => {
    const animation = node.animate([properties(from), properties(to)], {
      duration: 350,
      easing: "cubic-bezier(0.25, 0.13, 0.26, 0.98)",
      fill: "both",
    });
    animation.startTime = node.ownerDocument.timeline.currentTime;
    return animation;
  };
  const display: FilmstripDisplayTarget = {
    animateProgress(frames, spring: Spring, finish, itemAt) {
      const effects = new Map<number, Animation>();
      try {
        for (const [position, node] of nodes) {
          const item = rendered.get(position);
          if (item)
            effects.set(
              position,
              startProgress(node, item, frames, spring, itemAt),
            );
        }
        const clock = effects.values().next().value;
        if (!clock)
          throw new Error("Shared filmstrip animations are unavailable.");
        const running = { frames, spring, effects, clock, itemAt };
        progress = running;
        clock.onfinish = finish;
        return {
          currentTime: () =>
            typeof clock.currentTime === "number" ? clock.currentTime : 0,
          cancel() {
            clock.onfinish = null;
            clock.cancel();
            for (const effect of effects.values()) effect.cancel();
            effects.clear();
            if (progress === running) progress = null;
          },
        };
      } catch (error) {
        for (const effect of effects.values()) effect.cancel();
        throw error;
      }
    },
    render(items) {
      rendered = new Map(items.map((item) => [item.position, item]));
      for (const [position, node] of nodes) {
        const item = rendered.get(position);
        if (item) paint(node, item);
      }
    },
    animate(from, to, finish) {
      const effects = new Map<number, Animation>();
      try {
        const starts = new Map(from.map((item) => [item.position, item]));
        for (const item of to) {
          const node = nodes.get(item.position);
          const initial = starts.get(item.position);
          if (node && initial)
            effects.set(item.position, start(node, initial, item));
        }
        const selected = to.find((item) => item.opacity === 1);
        const clock =
          (selected ? effects.get(selected.position) : null) ??
          effects.values().next().value;
        if (!clock) throw new Error("Filmstrip animations are unavailable.");
        const running = {
          from: starts,
          to: new Map(to.map((item) => [item.position, item])),
          effects,
          clock,
        };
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
    register(position: number, node: HTMLButtonElement | null) {
      if (!node) {
        nodes.delete(position);
        active?.effects.get(position)?.cancel();
        active?.effects.delete(position);
        const effect = progress?.effects.get(position);
        if (effect && effect !== progress?.clock) effect.cancel();
        progress?.effects.delete(position);
        return;
      }
      nodes.set(position, node);
      const item = rendered.get(position);
      if (item) paint(node, item);
      if (progress && item && !progress.effects.has(position)) {
        const effect = startProgress(
          node,
          item,
          progress.frames,
          progress.spring,
          progress.itemAt,
        );
        effect.startTime = progress.clock.startTime;
        progress.effects.set(position, effect);
      }
      const from = active?.from.get(position);
      const to = active?.to.get(position);
      if (active && from && to && !active.effects.has(position)) {
        const effect = start(node, from, to);
        effect.startTime = active.clock.startTime;
        active.effects.set(position, effect);
      }
    },
  };
}
