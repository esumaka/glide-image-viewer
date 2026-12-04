import type { FilmstripDisplayTarget, FilmstripItem } from "../filmstrip";

type Frames = Parameters<
  NonNullable<FilmstripDisplayTarget["animateProgress"]>
>[0];
type Tile = {
  node: HTMLButtonElement;
  window: HTMLElement;
  image: HTMLImageElement;
};

const translate = (x: number, y = 0) =>
  `translate3d(${x.toFixed(6)}px, ${y.toFixed(6)}px, 0)`;

/** A stable track moves every tile; fixed rounded windows reveal its width. */
export function createBrowserFilmstripDisplay() {
  const tiles = new Map<number, Tile>();
  let track: HTMLDivElement | null = null;
  let rendered = new Map<number, FilmstripItem>();
  let trackX = 0;
  let active: {
    effects: Map<number, Animation[]>;
    clock: Animation;
    start(position: number, tile: Tile): Animation[];
  } | null = null;

  const styles = (item: FilmstripItem, origin: number, fullWidth: number) => [
    {
      transform: translate(item.x - origin, item.y),
      opacity: String(item.opacity),
    },
    { transform: translate(item.width - fullWidth) },
    { transform: translate((fullWidth - item.width) / 2) },
  ];
  const size = (tile: Tile, fullWidth: number) => {
    const width = `${fullWidth}px`;
    if (tile.node.style.width !== width) tile.node.style.width = width;
  };
  const paint = (tile: Tile, item: FilmstripItem) => {
    size(tile, item.fullWidth);
    const values = styles(item, trackX, item.fullWidth);
    for (const [index, node] of [tile.node, tile.window, tile.image].entries())
      Object.assign(node.style, values[index]);
  };
  const animate = (
    frames: Frames,
    timing: KeyframeAnimationOptions,
    finish: () => void,
    itemAt?: (position: number, offset: number) => FilmstripItem,
  ) => {
    const reference = rendered.values().next().value;
    if (!track || !reference)
      throw new Error("Filmstrip track is unavailable.");
    const samples = frames.map((frame) => ({
      offset: frame.offset,
      items: new Map(frame.items.map((item) => [item.position, item])),
    }));
    const sample = (position: number, index: number) => {
      const frame = samples[index];
      return (
        frame &&
        (itemAt?.(position, frame.offset) ??
          frame.items.get(position) ??
          rendered.get(position))
      );
    };
    const origins = samples.map(
      (_, index) => sample(reference.position, index)?.x ?? trackX,
    );
    const effects = new Map<number, Animation[]>();
    const clock = track.animate(
      origins.map((x, index) => ({
        transform: translate(x),
        offset: samples[index]?.offset,
      })),
      timing,
    );
    clock.startTime = track.ownerDocument.timeline?.currentTime ?? null;
    const start = (position: number, tile: Tile) => {
      const values = samples.map((_, index) => sample(position, index));
      const fullWidth = Math.max(...values.map((item) => item?.fullWidth ?? 0));
      size(tile, fullWidth);
      const animations: Animation[] = [];
      effects.set(position, animations);
      for (const [part, node] of [
        tile.node,
        tile.window,
        tile.image,
      ].entries()) {
        const keyframes: Keyframe[] = values.map((item, index) => ({
          ...(item
            ? styles(item, origins[index] ?? trackX, fullWidth)[part]
            : {}),
          offset: samples[index]?.offset,
        }));
        const initial = values[0];
        if (initial)
          Object.assign(
            node.style,
            styles(initial, origins[0] ?? trackX, fullWidth)[part],
          );
        const first = keyframes[0];
        if (
          first &&
          keyframes.every(
            (frame) =>
              frame.transform === first.transform &&
              frame.opacity === first.opacity,
          )
        )
          continue;
        const animation = node.animate(keyframes, timing);
        animation.startTime = clock.startTime;
        animations.push(animation);
      }
      return animations;
    };
    try {
      for (const [position, tile] of tiles) start(position, tile);
      const running = { effects, clock, start };
      active = running;
      clock.onfinish = finish;
      return {
        currentTime: () =>
          typeof clock.currentTime === "number" ? clock.currentTime : 0,
        cancel() {
          clock.onfinish = null;
          clock.cancel();
          for (const animations of effects.values())
            for (const animation of animations) animation.cancel();
          effects.clear();
          if (active === running) {
            active = null;
            display.render([...rendered.values()]);
          }
        },
      };
    } catch (error) {
      clock.cancel();
      for (const animations of effects.values())
        for (const animation of animations) animation.cancel();
      throw error;
    }
  };
  const display: FilmstripDisplayTarget = {
    render(items) {
      rendered = new Map(items.map((item) => [item.position, item]));
      // Native effects own presentation until takeover or completion.
      if (active) return;
      trackX = items[0]?.x ?? trackX;
      if (track) track.style.transform = translate(trackX);
      for (const [position, tile] of tiles) {
        const item = rendered.get(position);
        if (item) paint(tile, item);
      }
    },
    animate(from, to, finish) {
      return animate(
        [
          { offset: 0, items: from },
          { offset: 1, items: to },
        ],
        {
          duration: 350,
          easing: "cubic-bezier(0.25, 0.13, 0.26, 0.98)",
          fill: "both",
        },
        finish,
      );
    },
    animateProgress(frames, spring, finish, itemAt) {
      if (
        !track?.ownerDocument.defaultView?.CSS.supports(
          "animation-timing-function",
          spring.easing,
        )
      )
        throw new Error("linear() is unavailable.");
      return animate(
        frames,
        { duration: spring.duration, easing: spring.easing, fill: "both" },
        finish,
        itemAt,
      );
    },
  };
  return {
    display,
    track(node: HTMLDivElement | null) {
      track = node;
      if (node) node.style.transform = translate(trackX);
    },
    register(position: number, node: HTMLButtonElement | null) {
      for (const animation of active?.effects.get(position) ?? [])
        animation.cancel();
      active?.effects.delete(position);
      if (!node) {
        tiles.delete(position);
        return;
      }
      const window = node.querySelector<HTMLElement>(".glide-filmstrip-window");
      const image = node.querySelector("img");
      if (!window || !image)
        throw new Error("Filmstrip windows are unavailable.");
      const tile = { node, window, image };
      tiles.set(position, tile);
      const item = rendered.get(position);
      if (item) paint(tile, item);
      if (active) active.start(position, tile);
    },
  };
}
