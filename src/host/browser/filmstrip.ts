import type {
  FilmstripAnimation,
  FilmstripDisplayTarget,
} from "../../viewer/filmstrip/controller";
import type {
  FilmstripFrame,
  FilmstripLayout,
  FilmstripPose,
  FilmstripTransition,
} from "../../viewer/filmstrip/layout";

type Presentation = {
  position: number;
  label: string;
  title: string;
  selected: boolean;
  url: string;
  placeholder?: boolean;
};
type Tile = {
  node: HTMLButtonElement;
  crop: HTMLDivElement;
  image: HTMLImageElement;
  width: number;
  presentation?: Presentation;
};
type Block = { node: HTMLDivElement; slots: HTMLDivElement[] };
type Style = Record<string, string>;
const blockSize = 8;
const blockOf = (position: number) => Math.floor((position - 1) / blockSize);
const slotOf = (position: number) => (position - 1) % blockSize;
const translateTrack = (x: number, y = 0) =>
  `translate3d(${x.toFixed(6)}px, ${y.toFixed(6)}px, 0)`;

const translate = (x: number, y = 0) =>
  Math.abs(x) < 1e-7 && Math.abs(y) < 1e-7
    ? "none"
    : `translate(${x.toFixed(6)}px, ${y.toFixed(6)}px)`;

/** Fixed blocks inherit expansion through tails, as in the motion prototype. */
export function createBrowserFilmstripDisplay() {
  let track: HTMLDivElement | null = null;
  let spacing: HTMLDivElement | null = null;
  let frame: FilmstripFrame | null = null;
  let prepared: FilmstripLayout | null = null;
  let anchor = 0;
  const blocks = new Map<number, Block>();
  let blockVersion = 0;
  let connectedVersion = -1;
  let metadata = new Map<number, FilmstripLayout["items"][number]>();
  const tiles = new Map<number, Tile>();
  const groups: HTMLDivElement[] = [];
  let cuts: number[] = [];
  let shaped = new Set<number>();
  let presentation: readonly Presentation[] = [];
  let select: (position: number) => void = () => {};
  const written = new WeakMap<HTMLElement, Map<string, string>>();
  const write = (node: HTMLElement, style: Style) => {
    let cache = written.get(node);
    if (!cache) {
      cache = new Map();
      written.set(node, cache);
    }
    for (const [key, value] of Object.entries(style))
      if (cache.get(key) !== value) {
        node.style.setProperty(key, value);
        cache.set(key, value);
      }
  };
  const container = () => {
    if (!track) throw new Error("Filmstrip track is unavailable.");
    const node = track.ownerDocument.createElement("div");
    node.className = "glide-filmstrip-spacing";
    return node;
  };
  const move = (
    parent: HTMLElement,
    node: HTMLElement,
    next: Element | null = null,
  ) => {
    if (node.parentElement === parent && node.nextElementSibling === next)
      return;
    const focus = node.ownerDocument.activeElement;
    if (
      node.isConnected &&
      parent.isConnected &&
      "moveBefore" in parent &&
      typeof parent.moveBefore === "function"
    )
      parent.moveBefore(node, next);
    else parent.insertBefore(node, next);
    if (
      focus instanceof HTMLElement &&
      focus.isConnected &&
      node.contains(focus) &&
      focus !== node.ownerDocument.activeElement
    )
      focus.focus({ preventScroll: true });
  };
  const ensureBlock = (id: number) => {
    let block = blocks.get(id);
    if (block) return block;
    const node = container();
    node.dataset.block = String(id);
    const slots = [node];
    for (let i = 0; i < blockSize; i++) {
      const tail = container();
      slots[i]?.append(tail);
      slots.push(tail);
    }
    block = { node, slots };
    blocks.set(id, block);
    blockVersion++;
    return block;
  };
  const tail = (position: number) =>
    ensureBlock(blockOf(position)).slots[slotOf(position) + 1];
  // Rebuild only when an animated shape crosses an eight-position block boundary.
  const connect = (keys: readonly number[]) => {
    if (!track || !spacing) return;
    const next = [...new Set(keys.map(blockOf))].sort((a, b) => a - b);
    const changed =
      next.length !== cuts.length || next.some((id, i) => id !== cuts[i]);
    if (!changed && connectedVersion === blockVersion) return;
    if (changed) {
      for (const group of groups) move(spacing, group);
      cuts = next;
    }
    while (groups.length <= cuts.length) {
      const group = container();
      spacing.append(group);
      groups.push(group);
    }
    for (const id of cuts) ensureBlock(id);
    const ordered = [...blocks].sort(([a], [b]) => a - b);
    for (let i = ordered.length - 1; i >= 0; i--) {
      const entry = ordered[i];
      if (!entry) continue;
      const [id, block] = entry;
      const groupIndex = cuts.filter((cut) => cut < id).length;
      const parent = groups[groupIndex];
      if (!parent) continue;
      const nextEntry = ordered[i + 1];
      const sibling =
        nextEntry &&
        cuts.filter((cut) => cut < nextEntry[0]).length === groupIndex
          ? nextEntry[1].node
          : null;
      move(parent, block.node, sibling);
    }
    for (const [i, id] of cuts.entries()) {
      const parent = ensureBlock(id).slots[blockSize],
        group = groups[i + 1];
      if (parent && group) move(parent, group);
    }
    connectedVersion = blockVersion;
  };
  const available = new Set<Animation>();
  const release = (animation: Animation) => {
    animation.onfinish = null;
    animation.cancel();
    const effect = animation.effect as KeyframeEffect | null;
    if (effect) effect.target = null;
    available.add(animation);
  };
  const start = (
    node: HTMLElement,
    frames: Keyframe[],
    timing: OptionalEffectTiming,
    time: number | CSSNumericValue | null,
  ) => {
    let animation = available.values().next().value;
    if (animation) available.delete(animation);
    try {
      if (animation) {
        const effect = animation.effect as KeyframeEffect;
        effect.target = node;
        effect.setKeyframes(frames);
        effect.updateTiming(timing);
        animation.play();
      } else animation = node.animate(frames, timing);
      animation.startTime = time;
      return animation;
    } catch (error) {
      if (animation) release(animation);
      throw error;
    }
  };
  let active: {
    plan: FilmstripTransition;
    effects: Map<HTMLElement, Animation>;
    keys: number[];
    time: number | CSSNumericValue | null;
    recover?: (elapsed: number) => void;
    cancel(): void;
    fail(): void;
  } | null = null;
  const shape = (pose: FilmstripPose, position: number) =>
    pose.shapes.find((item) => item.position === position);
  const rootStyle = (pose: FilmstripPose): Style => ({
    transform: translateTrack(
      (anchor - pose.position) *
        ((frame?.layout.height ?? 0) * 0.75 + (frame?.layout.gap ?? 0)),
    ),
  });
  const spacingStyle = (pose: FilmstripPose): Style => ({
    transform: translate(
      (frame?.layout.center ?? 0) -
        ((frame?.layout.height ?? 0) * 0.75) / 2 -
        pose.shapes.reduce((sum, item) => sum + item.expansion, 0) / 2,
    ),
  });
  const tileStyles = (
    position: number,
    tile: Tile,
    pose: FilmstripPose,
  ): Style[] => {
    const layout = frame?.layout;
    if (!layout) return [];
    const value = shape(pose, position);
    const hidden = Math.max(
      0,
      tile.width - layout.height * 0.75 - (value?.expansion ?? 0),
    );
    return [
      {
        transform: translate(
          (position - anchor) * (layout.height * 0.75 + layout.gap),
          -layout.lift * (value?.weight ?? 0),
        ),
        opacity: String(pose.muted ? 0.65 : 0.65 + 0.35 * (value?.weight ?? 0)),
      },
      { transform: translate(-hidden) },
      { transform: translate(hidden / 2) },
    ];
  };
  const paintTile = (position: number, tile: Tile, pose: FilmstripPose) => {
    const styles = tileStyles(position, tile, pose);
    for (const [i, node] of [tile.node, tile.crop, tile.image].entries())
      write(node, styles[i] ?? {});
  };
  const paint = (pose: FilmstripPose) => {
    if (!track || !spacing) return;
    write(track, rootStyle(pose));
    write(spacing, spacingStyle(pose));
    for (const position of new Set([
      ...shaped,
      ...pose.shapes.map((s) => s.position),
    ])) {
      const offset = tail(position);
      if (offset)
        write(offset, {
          transform: translate(shape(pose, position)?.expansion ?? 0),
        });
      const tile = tiles.get(position);
      if (tile) paintTile(position, tile, pose);
    }
    shaped = new Set(pose.shapes.map((s) => s.position));
  };
  const addEffect = (
    node: HTMLElement,
    styles: Style[],
    offsets: readonly number[],
  ) => {
    const state = active;
    if (!state || state.effects.has(node)) return;
    const first = styles[0];
    if (!first) return;
    write(node, first);
    if (
      styles.every((style) =>
        Object.keys(first).every((key) => style[key] === first[key]),
      )
    )
      return;
    const frames = styles.map((style, i) => ({ ...style, offset: offsets[i] }));
    state.effects.set(
      node,
      start(
        node,
        frames,
        {
          duration: state.plan.duration,
          easing: state.plan.easing,
          fill: "both",
        },
        state.time,
      ),
    );
  };
  const animateTile = (position: number, tile: Tile) => {
    if (!active || !active.keys.includes(position)) return;
    const frames = active.plan.frames;
    const values = frames.map((f) => tileStyles(position, tile, f.pose));
    for (const [i, node] of [tile.node, tile.crop, tile.image].entries())
      addEffect(
        node,
        values.map((styles) => styles[i] ?? {}),
        frames.map((f) => f.offset),
      );
  };
  const prepare = () => {
    if (!frame || !track || prepared === frame.layout) return;
    const layout = frame.layout;
    if (!prepared || (!active && Math.abs(frame.pose.position - anchor) > 1024))
      anchor = Math.floor(frame.pose.position / 256) * 256;
    prepared = layout;
    metadata = new Map(layout.items.map((item) => [item.position, item]));
    const retained = new Set(
      layout.items.map((item) => blockOf(item.position)),
    );
    const keys = active?.keys ?? frame.pose.shapes.map((s) => s.position);
    for (const key of keys) retained.add(blockOf(key));
    for (const id of retained) ensureBlock(id);
    // Unhook inherited groups before retiring a block that previously owned one.
    if (spacing)
      for (const group of groups)
        if (
          group.parentElement &&
          group.parentElement !== spacing &&
          ![...retained].some((id) => blocks.get(id)?.node.contains(group))
        )
          move(spacing, group);
    for (const [id, block] of blocks)
      if (!retained.has(id)) {
        block.node.remove();
        blocks.delete(id);
        blockVersion++;
      }
    connect(keys);
    for (const item of layout.items) {
      const tile = tiles.get(item.position);
      if (!tile) continue;
      tile.width = item.fullWidth;
      write(tile.node, { width: `${tile.width}px` });
      if (!active?.keys.includes(item.position))
        paintTile(item.position, tile, frame.pose);
    }
  };
  const updateTiles = () => {
    if (!track || !frame) return;
    const wanted = new Set(presentation.map((item) => item.position));
    for (const [position, tile] of tiles)
      if (!wanted.has(position)) {
        for (const node of [tile.node, tile.crop, tile.image]) {
          const effect = active?.effects.get(node);
          if (effect) {
            release(effect);
            active?.effects.delete(node);
          }
        }
        tile.node.remove();
        tiles.delete(position);
      }
    for (const item of presentation) {
      const geometry = metadata.get(item.position);
      if (!geometry) continue;
      let tile = tiles.get(item.position);
      if (!tile) {
        const node = track.ownerDocument.createElement("button");
        node.type = "button";
        node.className = "glide-filmstrip-item";
        node.dataset.position = String(item.position);
        const crop = track.ownerDocument.createElement("div");
        crop.className = "glide-filmstrip-window";
        const image = track.ownerDocument.createElement("img");
        image.alt = "";
        image.draggable = false;
        image.decoding = "async";
        crop.append(image);
        node.append(crop);
        node.addEventListener("click", () => select(item.position));
        tile = { node, crop, image, width: geometry.fullWidth };
        tiles.set(item.position, tile);
        const parent = ensureBlock(blockOf(item.position)).slots[
          slotOf(item.position)
        ];
        if (parent) move(parent, node, parent.firstElementChild);
        write(node, { width: `${tile.width}px` });
        paintTile(item.position, tile, frame.pose);
        try {
          animateTile(item.position, tile);
        } catch {
          active?.fail();
        }
      }
      const previous = tile.presentation;
      if (previous?.label !== item.label)
        tile.node.setAttribute("aria-label", item.label);
      if (previous?.title !== item.title) tile.node.title = item.title;
      if (previous?.selected !== item.selected) {
        if (item.selected) tile.node.setAttribute("aria-current", "true");
        else tile.node.removeAttribute("aria-current");
      }
      if (previous?.url !== item.url) tile.image.src = item.url;
      if (previous?.placeholder !== item.placeholder)
        tile.image.classList.toggle(
          "glide-filmstrip-placeholder",
          !!item.placeholder,
        );
      tile.presentation = item;
    }
  };
  const display: FilmstripDisplayTarget = {
    render(next) {
      // Keep the last bounded window for the shell's hide/close transition.
      // Unmount releases it; showing the strip supplies a fresh layout.
      if (!next.layout.items.length) {
        active?.cancel();
        return;
      }
      frame = next;
      prepare();
      if (!active) {
        connect(next.pose.shapes.map((s) => s.position));
        paint(next.pose);
      }
    },
    animate(plan, finish): FilmstripAnimation {
      if (!track || !spacing || !frame)
        throw new Error("Filmstrip track is unavailable.");
      if (
        plan.easing.startsWith("linear(") &&
        !track.ownerDocument.defaultView?.CSS?.supports(
          "animation-timing-function",
          plan.easing,
        )
      )
        throw new Error("Linear easing is unavailable.");
      active?.cancel();
      const keys = [
        ...new Set(
          plan.frames.flatMap((f) => f.pose.shapes.map((s) => s.position)),
        ),
      ].sort((a, b) => a - b);
      connect(keys);
      const state: NonNullable<typeof active> = {
        plan,
        keys,
        effects: new Map(),
        time: track.ownerDocument.timeline?.currentTime ?? null,
        cancel() {
          for (const effect of state.effects.values()) release(effect);
          state.effects.clear();
          if (active === state) active = null;
        },
        fail() {
          const elapsed = currentTime();
          state.cancel();
          state.recover?.(elapsed);
        },
      };
      const currentTime = () => {
        const value = state.effects.values().next().value?.currentTime;
        return typeof value === "number" ? value : 0;
      };
      active = state;
      try {
        const poses = plan.frames.map((f) => f.pose),
          offsets = plan.frames.map((f) => f.offset);
        addEffect(track, poses.map(rootStyle), offsets);
        addEffect(spacing, poses.map(spacingStyle), offsets);
        for (const position of new Set([...shaped, ...keys])) {
          const offset = tail(position);
          if (offset)
            addEffect(
              offset,
              poses.map((pose) => ({
                transform: translate(shape(pose, position)?.expansion ?? 0),
              })),
              offsets,
            );
          const tile = tiles.get(position);
          if (tile) {
            if (keys.includes(position)) animateTile(position, tile);
            else paintTile(position, tile, poses[0] ?? frame.pose);
          }
        }
        shaped = new Set(keys);
        const clock = state.effects.values().next().value;
        if (!clock)
          throw new Error("Filmstrip trajectory has no changing properties.");
        clock.onfinish = () => {
          if (active === state) finish();
        };
      } catch (error) {
        state.cancel();
        throw error;
      }
      return {
        currentTime,
        cancel: state.cancel,
        onFailure(recover) {
          state.recover = recover;
        },
      };
    },
  };
  return {
    display,
    track(node: HTMLDivElement | null) {
      if (track === node) return;
      active?.cancel();
      track?.replaceChildren();
      blocks.clear();
      blockVersion++;
      connectedVersion = -1;
      metadata.clear();
      tiles.clear();
      groups.length = 0;
      cuts = [];
      shaped.clear();
      prepared = null;
      track = node;
      spacing = node ? container() : null;
      if (node && spacing) {
        node.append(spacing);
        prepare();
        updateTiles();
        if (frame) paint(frame.pose);
      }
    },
    update(
      items: readonly Presentation[],
      onSelect: (position: number) => void,
    ) {
      presentation = items;
      select = onSelect;
      updateTiles();
    },
  };
}
