import type { FilmstripDisplayTarget, FilmstripItem } from "../filmstrip";

type Frames = Parameters<
  NonNullable<FilmstripDisplayTarget["animateProgress"]>
>[0];
type Tile = {
  node: HTMLButtonElement;
  window: HTMLElement;
  image: HTMLImageElement;
  x: number;
};

const translate = (x: number, y = 0) =>
  `translate3d(${x.toFixed(6)}px, ${y.toFixed(6)}px, 0)`;

/** Shared spacing bands move tiles together; only local shapes own tile effects. */
export function createBrowserFilmstripDisplay() {
  const tiles = new Map<number, Tile>();
  const written = new WeakMap<HTMLElement, Map<string, string>>();
  const writeStyle = (
    node: HTMLElement,
    values: Readonly<Record<string, string | undefined>>,
  ) => {
    let previous = written.get(node);
    if (!previous) {
      previous = new Map();
      written.set(node, previous);
    }
    // Compare generated values: CSSOM normalizes transform numbers and units.
    for (const [property, value] of Object.entries(values)) {
      if (value === undefined || previous.get(property) === value) continue;
      node.style.setProperty(property, value);
      previous.set(property, value);
    }
  };
  // Reuse a bounded high-water pool across interruptions and window changes.
  // Idle effects have no target, so they cannot retain retired thumbnail DOM.
  const available = new Set<Animation>();
  const release = (animation: Animation) => {
    if (available.has(animation)) return;
    animation.onfinish = null;
    animation.cancel();
    const effect = animation.effect as KeyframeEffect | null;
    if (effect) effect.target = null;
    available.add(animation);
  };
  const startEffect = (
    node: HTMLElement,
    frames: Keyframe[],
    timing: OptionalEffectTiming,
    startTime: number | CSSNumericValue | null,
  ) => {
    let animation = available.values().next().value;
    if (animation) {
      available.delete(animation);
    }
    try {
      if (animation) {
        const effect = animation.effect as KeyframeEffect;
        effect.target = node;
        effect.setKeyframes(frames);
        effect.updateTiming(timing);
        animation.play();
      } else animation = node.animate(frames, timing);
      animation.startTime = startTime;
      return animation;
    } catch (error) {
      if (animation) release(animation);
      throw error;
    }
  };
  let track: HTMLDivElement | null = null;
  let rendered = new Map<number, FilmstripItem>();
  const trackX = 0;
  let active: {
    effects: Map<number, Animation[]>;
    clock: Animation;
    start(position: number, tile: Tile): Animation[];
    cancel(): void;
    fail(): void;
  } | null = null;
  const bands = new Map<HTMLDivElement, { origin: number }>();
  const insert = (
    parent: HTMLElement,
    node: HTMLElement,
    next: Element | null,
  ) => {
    if (node.parentElement === parent && node.nextElementSibling === next)
      return;
    const focused = node.ownerDocument.activeElement;
    if (
      node.isConnected &&
      parent.isConnected &&
      "moveBefore" in parent &&
      typeof parent.moveBefore === "function"
    )
      parent.moveBefore(node, next);
    else parent.insertBefore(node, next);
    if (
      focused instanceof HTMLElement &&
      focused.isConnected &&
      focused !== node.ownerDocument.activeElement &&
      node.contains(focused)
    )
      focused.focus({ preventScroll: true });
  };
  const move = (node: HTMLElement, parent: HTMLElement) => {
    if (node.parentElement === parent) return;
    const position = Number(node.dataset.position);
    const next = [...parent.children].find(
      (child) => Number((child as HTMLElement).dataset.position) > position,
    );
    insert(parent, node, next ?? null);
  };
  const order = () => {
    if (!track) return;
    const firstPosition = (node: Element) =>
      Number(
        (node.matches("button") ? node : node.firstElementChild)?.getAttribute(
          "data-position",
        ),
      );
    const ordered = [...track.children]
      .filter((node) => node.matches("button") || node.childElementCount)
      .sort((a, b) => firstPosition(a) - firstPosition(b));
    for (let index = ordered.length - 1; index >= 0; index--) {
      const node = ordered[index];
      if (node instanceof HTMLElement)
        insert(track, node, ordered[index + 1] ?? null);
    }
  };
  const bandOrigin = (tile: Tile) =>
    bands.get(tile.node.parentElement as HTMLDivElement)?.origin ?? 0;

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
    tile.x = item.x - trackX - bandOrigin(tile);
    const values = styles(item, trackX + bandOrigin(tile), item.fullWidth);
    for (const [index, node] of [tile.node, tile.window, tile.image].entries())
      writeStyle(node, values[index] ?? {});
  };
  const animate = (
    frames: Frames,
    timing: OptionalEffectTiming,
    finish: () => void,
    itemAt?: (position: number, offset: number) => FilmstripItem,
  ) => {
    if (!track || !rendered.size)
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
    // Keep the track's transform fixed throughout the transition. Ordinary
    // thumbnails receive their shared movement through spacing bands, so the
    // end-of-animation handoff does not drop an ancestor translation first.
    const origins = samples.map(() => trackX);
    const effects = new Map<number, Animation[]>();
    const spacing: {
      movement: number[];
      positions: number[];
      node: HTMLDivElement;
      animation: Animation | null;
    }[] = [];
    const clock = startEffect(
      track,
      origins.map((x, index) => ({
        transform: translate(x),
        offset: samples[index]?.offset,
      })),
      timing,
      track.ownerDocument.timeline?.currentTime ?? null,
    );
    const movementAt = (position: number) => {
      const values = samples.map((_, index) => sample(position, index));
      const x = (values[0]?.x ?? 0) - (origins[0] ?? trackX);
      return values.map(
        (item, index) => (item?.x ?? 0) - (origins[index] ?? trackX) - x,
      );
    };
    const sameMovement = (a: number[], b: number[]) =>
      a.every((value, index) => Math.abs(value - (b[index] ?? 0)) < 0.00001);
    const shapeAt = (position: number) => {
      const first = sample(position, 0);
      return samples.some((_, index) => {
        const item = sample(position, index);
        return (
          item?.width !== first?.width ||
          item?.y !== first?.y ||
          item?.opacity !== first?.opacity
        );
      });
    };
    const createBand = (movement: number[], positions: number[]) => {
      if (!track) throw new Error("Filmstrip track is unavailable.");
      const unused = [...bands.keys()].filter(
        (node) => !spacing.some((band) => band.node === node),
      );
      const score = (node: HTMLDivElement) =>
        positions.reduce(
          (count, position) =>
            count + Number(tiles.get(position)?.node.parentElement === node),
          0,
        );
      const node =
        unused.sort((a, b) => score(b) - score(a))[0] ??
        track.ownerDocument.createElement("div");
      node.className = "glide-filmstrip-spacing";
      if (node.parentElement !== track) track.append(node);
      // Preserve existing local coordinates. Only nodes crossing a shape boundary move.
      const retained = positions
        .map((position) => ({
          tile: tiles.get(position),
          item: sample(position, 0),
        }))
        .find(({ tile, item }) => tile?.node.parentElement === node && item);
      const origin =
        retained?.tile && retained.item
          ? retained.item.x - (origins[0] ?? trackX) - retained.tile.x
          : 0;
      bands.set(node, { origin });
      writeStyle(node, { transform: translate(origin) });
      const band = {
        movement,
        positions,
        node,
        animation: null as Animation | null,
      };
      spacing.push(band);
      if (movement.some((value) => Math.abs(value) > 0.00001))
        band.animation = startEffect(
          node,
          movement.map((value, index) => ({
            transform: translate(origin + value),
            offset: samples[index]?.offset,
          })),
          timing,
          clock.startTime,
        );
      return band;
    };
    const start = (position: number, tile: Tile) => {
      const values = samples.map((_, index) => sample(position, index));
      const fullWidth = Math.max(...values.map((item) => item?.fullWidth ?? 0));
      size(tile, fullWidth);
      const animations: Animation[] = [];
      effects.set(position, animations);
      const initial = values[0];
      const shape = shapeAt(position);
      let band = spacing.find((candidate) =>
        candidate.positions.includes(position),
      );
      if (!shape && !band) {
        const movement = movementAt(position);
        band =
          spacing.find(
            (candidate) =>
              sameMovement(candidate.movement, movement) &&
              candidate.positions.some((at) => Math.abs(at - position) === 1),
          ) ?? createBand(movement, []);
        band.positions.push(position);
      }
      const parent = shape ? track : band?.node;
      if (!parent) throw new Error("Filmstrip movement group is unavailable.");
      move(tile.node, parent);
      if (initial) paint(tile, { ...initial, fullWidth });
      // Ordinary tiles inherit their entire trajectory from a spacing parent.
      if (!shape) return animations;
      for (const [part, node] of [
        tile.node,
        tile.window,
        tile.image,
      ].entries()) {
        const keyframes: Keyframe[] = values.map((item, index) => ({
          ...(item
            ? part === 0
              ? {
                  transform: translate(
                    item.x - (origins[index] ?? trackX),
                    item.y,
                  ),
                  opacity: String(item.opacity),
                }
              : styles(item, origins[index] ?? trackX, fullWidth)[part]
            : {}),
          offset: samples[index]?.offset,
        }));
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
        const animation = startEffect(node, keyframes, timing, clock.startTime);
        animations.push(animation);
      }
      return animations;
    };
    try {
      const plans: { movement: number[]; positions: number[] }[] = [];
      for (const position of [...rendered.keys()].sort((a, b) => a - b)) {
        if (shapeAt(position)) continue;
        const movement = movementAt(position);
        const previous = plans.at(-1);
        if (
          previous &&
          previous.positions.at(-1) === position - 1 &&
          sameMovement(previous.movement, movement)
        )
          previous.positions.push(position);
        else plans.push({ movement, positions: [position] });
      }
      // Assign large runs first, so a new one-tile band cannot steal a stable run.
      for (const plan of [...plans].sort(
        (a, b) => b.positions.length - a.positions.length,
      ))
        createBand(plan.movement, plan.positions);
      for (const [position, tile] of [...tiles].sort(([a], [b]) => a - b))
        start(position, tile);
      order();
      let cancelled = false;
      let recover: ((elapsed: number) => void) | undefined;
      const running = {
        effects,
        clock,
        start,
        fail() {
          const elapsed =
            typeof clock.currentTime === "number" ? clock.currentTime : 0;
          const callback = recover;
          running.cancel();
          callback?.(elapsed);
        },
        cancel() {
          if (cancelled) return;
          cancelled = true;
          recover = undefined;
          release(clock);
          for (const animations of effects.values())
            for (const animation of animations) release(animation);
          for (const band of spacing)
            if (band.animation) release(band.animation);
          effects.clear();
          if (active === running) {
            active = null;
            display.render([...rendered.values()]);
          }
        },
      };
      active = running;
      clock.onfinish = () => {
        if (clock.playState === "finished") finish();
      };
      return {
        currentTime: () =>
          typeof clock.currentTime === "number" ? clock.currentTime : 0,
        cancel: running.cancel,
        onFailure(callback: (elapsed: number) => void) {
          recover = callback;
        },
      };
    } catch (error) {
      release(clock);
      for (const animations of effects.values())
        for (const animation of animations) release(animation);
      for (const band of spacing) if (band.animation) release(band.animation);
      throw error;
    }
  };
  const display: FilmstripDisplayTarget = {
    render(items) {
      rendered = new Map(items.map((item) => [item.position, item]));
      // Native effects own presentation until takeover or completion.
      if (active) return;
      if (track) writeStyle(track, { transform: translate(trackX) });
      // Commit each inherited offset once; settled/takeover renders keep ordinary
      // local transforms stable instead of rewriting every tile after cancellation.
      for (const [node, band] of bands) {
        const tile = [...tiles.values()].find(
          (tile) =>
            tile.node.parentElement === node &&
            rendered.has(Number(tile.node.dataset.position)),
        );
        const item = tile && rendered.get(Number(tile.node.dataset.position));
        if (tile && item) {
          band.origin = item.x - trackX - tile.x;
          writeStyle(node, { transform: translate(band.origin) });
        }
      }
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
  type Presentation = readonly {
    position: number;
    label: string;
    title: string;
    url: string;
    selected: boolean;
  }[];
  let latest: {
    items: Presentation;
    select: (position: number) => void;
  } | null = null;
  const adapter = {
    display,
    track(node: HTMLDivElement | null) {
      if (track === node) return;
      active?.cancel();
      // The host owns every child of the otherwise empty React track.
      // Ref detach can precede layout-effect cleanup during StrictMode replay.
      track?.replaceChildren();
      available.clear();
      tiles.clear();
      bands.clear();
      track = node;
      if (node) {
        writeStyle(node, { transform: translate(trackX) });
        if (latest) adapter.update(latest.items, latest.select);
      }
    },
    update(items: Presentation, select: (position: number) => void) {
      latest = { items, select };
      if (!track) return;
      const positions = new Set(items.map((item) => item.position));
      for (const [position, tile] of tiles) {
        if (positions.has(position)) continue;
        register(position, null);
        tile.node.remove();
      }
      for (const item of items) {
        let tile = tiles.get(item.position);
        if (!tile) {
          const node = track.ownerDocument.createElement("button");
          node.type = "button";
          node.dataset.position = String(item.position);
          node.className = "glide-filmstrip-item";
          const window = track.ownerDocument.createElement("span");
          window.className = "glide-filmstrip-window";
          const image = track.ownerDocument.createElement("img");
          image.alt = "";
          image.draggable = false;
          window.append(image);
          node.append(window);
          node.onclick = () => select(item.position);
          track.append(node);
          register(item.position, node);
          tile = tiles.get(item.position);
        }
        if (!tile) continue;
        if (tile.node.getAttribute("aria-label") !== item.label)
          tile.node.setAttribute("aria-label", item.label);
        if (item.selected && tile.node.getAttribute("aria-current") !== "true")
          tile.node.setAttribute("aria-current", "true");
        else if (!item.selected && tile.node.hasAttribute("aria-current"))
          tile.node.removeAttribute("aria-current");
        if (tile.node.title !== item.title) tile.node.title = item.title;
        if (tile.image.getAttribute("src") !== item.url)
          tile.image.src = item.url;
      }
      order();
    },
  };
  return adapter;
  function register(position: number, node: HTMLButtonElement | null) {
    for (const animation of active?.effects.get(position) ?? [])
      release(animation);
    active?.effects.delete(position);
    if (!node) {
      tiles.delete(position);
      return;
    }
    const window = node.querySelector<HTMLElement>(".glide-filmstrip-window");
    const image = node.querySelector("img");
    if (!window || !image)
      throw new Error("Filmstrip windows are unavailable.");
    const tile = { node, window, image, x: 0 };
    tiles.set(position, tile);
    const item = rendered.get(position);
    if (item) paint(tile, item);
    const running = active;
    if (running) {
      try {
        running.start(position, tile);
      } catch {
        // The domain owner continues the same trajectory from the native sample.
        running.fail();
      }
    }
  }
}
