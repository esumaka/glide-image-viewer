import type { ImageMotionBoundary } from "./image-motion";
import type { ViewerImage } from "./viewer-session";

export interface FilmstripItem {
  readonly position: number;
  readonly imageId: string | null;
  readonly title: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly opacity: number;
}

export interface FilmstripSnapshot {
  readonly visible: boolean;
  readonly center: number;
  readonly height: number;
  readonly gap: number;
  readonly lift: number;
  readonly bottom: number;
  readonly items: readonly FilmstripItem[];
}

/** The display borrows only geometry. Media references remain with the media owner. */
export interface FilmstripDisplayTarget {
  render(items: readonly FilmstripItem[]): void;
  animate?(
    from: readonly FilmstripItem[],
    to: readonly FilmstripItem[],
    finish: () => void,
  ): { currentTime(): number; cancel(): void };
}

const duration = 350;

// Invert the time coordinate of the specified cubic, not its curve parameter.
function eased(time: number) {
  const x = Math.max(0, Math.min(1, time / duration));
  if (x === 0 || x === 1) return x;
  const cubic = (u: number, a: number, b: number) =>
    3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u ** 2 * b + u ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i++) {
    const middle = (low + high) / 2;
    if (cubic(middle, 0.25, 0.26) < x) low = middle;
    else high = middle;
  }
  return cubic((low + high) / 2, 0.13, 0.98);
}

function interpolate(
  from: readonly FilmstripItem[],
  to: readonly FilmstripItem[],
  time: number,
) {
  const progress = eased(time);
  const previous = new Map(from.map((item) => [item.position, item]));
  return to.map((item) => {
    const start = previous.get(item.position) ?? item;
    const between = (a: number, b: number) => a + (b - a) * progress;
    return {
      ...item,
      x: between(start.x, item.x),
      y: between(start.y, item.y),
      width: between(start.width, item.width),
      opacity: between(start.opacity, item.opacity),
    };
  });
}

export function createFilmstrip(
  boundary?: ImageMotionBoundary,
  changed: () => void = () => {},
) {
  let snapshot: FilmstripSnapshot = Object.freeze({
    visible: false,
    center: 0,
    height: 46,
    gap: 6,
    lift: 6,
    bottom: 12,
    items: Object.freeze([]),
  });
  let committed: readonly FilmstripItem[] = [];
  let rendered: readonly FilmstripItem[] = [];
  let target: FilmstripDisplayTarget | null = null;
  let frame: number | null = null;
  let native: {
    from: readonly FilmstripItem[];
    to: readonly FilmstripItem[];
    animation: ReturnType<NonNullable<FilmstripDisplayTarget["animate"]>>;
  } | null = null;
  let generation = 0;
  let position = 0;
  let stopped = false;
  const paint = (items: readonly FilmstripItem[]) => {
    rendered = items;
    target?.render(items);
  };
  const cancel = () => {
    generation++;
    if (frame !== null) boundary?.cancelFrame(frame);
    frame = null;
    native?.animation.cancel();
    native = null;
  };
  const finish = (notify = true) => {
    const extra = snapshot.items.length !== committed.length;
    cancel();
    paint(committed);
    snapshot = Object.freeze({ ...snapshot, items: committed });
    if (notify && extra) changed();
  };
  const unsubscribe = boundary?.subscribeInterruption?.(() => finish());
  return {
    getSnapshot: () => snapshot,
    attach(display: FilmstripDisplayTarget) {
      target = display;
      paint(rendered);
      return () => {
        if (target !== display) return;
        finish(false);
        target = null;
      };
    },
    update(
      nextPosition: number,
      total: number,
      width: number,
      wide: boolean,
      visible: boolean,
      imageAt: (position: number) => ViewerImage | null,
      animate = true,
      currentDimensions: {
        readonly width: number;
        readonly height: number;
      } | null = null,
    ) {
      if (stopped) return snapshot;
      const height = wide ? 56 : 46;
      const gap = wide ? 8 : 6;
      const lift = wide ? 8 : 6;
      const normal = height * 0.75;
      const selected =
        currentDimensions ?? imageAt(nextPosition)?.visual_files?.[0];
      const aspect =
        selected &&
        Number.isFinite(selected.width) &&
        Number.isFinite(selected.height) &&
        selected.width > 0 &&
        selected.height > 0
          ? selected.width / selected.height
          : 0.75;
      const expanded = height * Math.max(0.75, Math.min(16 / 9, aspect));
      const itemAt = (at: number): FilmstripItem => {
        const image = imageAt(at);
        const itemWidth = at === nextPosition ? expanded : normal;
        const center =
          width / 2 +
          (at - nextPosition) * (normal + gap) +
          (at < nextPosition
            ? -(expanded - normal) / 2
            : at > nextPosition
              ? (expanded - normal) / 2
              : 0);
        return Object.freeze({
          position: at,
          imageId: image?.id ?? null,
          title: image?.title ?? null,
          x: center - itemWidth / 2,
          y: at === nextPosition ? -lift : 0,
          width: itemWidth,
          opacity: at === nextPosition ? 1 : 0.65,
        });
      };
      const items: FilmstripItem[] = [];
      const shown = visible && total > 1 && width > 0;
      if (shown) {
        // Find actual intersections first, then retain exactly five neighbors per side.
        const radius = Math.ceil(width / 2 / (normal + gap)) + 1;
        const candidates: FilmstripItem[] = [];
        for (
          let at = Math.max(1, nextPosition - radius);
          at <= Math.min(total, nextPosition + radius);
          at++
        ) {
          const item = itemAt(at);
          if (item.x < width && item.x + item.width > 0) candidates.push(item);
        }
        const first = Math.max(
          1,
          (candidates[0]?.position ?? nextPosition) - 5,
        );
        const last = Math.min(
          total,
          (candidates.at(-1)?.position ?? nextPosition) + 5,
        );
        for (let at = first; at <= last; at++) items.push(itemAt(at));
      }
      const geometryChanged =
        items.length !== committed.length ||
        items.some((item, index) => {
          const previous = committed[index];
          return (
            !previous ||
            item.position !== previous.position ||
            item.x !== previous.x ||
            item.y !== previous.y ||
            item.width !== previous.width ||
            item.opacity !== previous.opacity
          );
        });
      const layoutChanged =
        snapshot.center !== width / 2 ||
        snapshot.height !== height ||
        snapshot.visible !== shown;
      if (!geometryChanged && !layoutChanged) {
        const data = new Map(items.map((item) => [item.position, item]));
        committed = Object.freeze(items);
        snapshot = Object.freeze({
          ...snapshot,
          items: Object.freeze(
            snapshot.items.map((item) => ({
              ...item,
              imageId: data.get(item.position)?.imageId ?? null,
              title: data.get(item.position)?.title ?? null,
            })),
          ),
        });
        return snapshot;
      }
      if (native)
        paint(
          interpolate(native.from, native.to, native.animation.currentTime()),
        );
      cancel();
      const from = rendered;
      const previousPosition = position;
      position = nextPosition;
      committed = Object.freeze(items);
      snapshot = Object.freeze({
        visible: shown,
        center: width / 2,
        height,
        gap,
        lift,
        bottom: wide ? 15 : 12,
        items: committed,
      });
      if (
        !animate ||
        layoutChanged ||
        !from.length ||
        !items.length ||
        !target ||
        !boundary ||
        boundary.reducedMotion() ||
        Math.abs(nextPosition - previousPosition) * (normal + gap) > width
      ) {
        paint(committed);
        return snapshot;
      }
      const retained = from.filter(
        (item) =>
          item.x < width + 5 * (normal + gap) &&
          item.x + item.width > -5 * (normal + gap),
      );
      const positions = new Set(
        [...items, ...retained].map((item) => item.position),
      );
      const to = [...positions]
        .sort((a, b) => a - b)
        .filter((at) => at <= total)
        .map(itemAt);
      const old = new Map(from.map((item) => [item.position, item]));
      const delta = (nextPosition - previousPosition) * (normal + gap);
      const start = to.map(
        (item) =>
          old.get(item.position) ?? {
            ...item,
            x: item.x + delta,
            width: normal,
            y: 0,
            opacity: 0.65,
          },
      );
      snapshot = Object.freeze({ ...snapshot, items: Object.freeze(to) });
      paint(start);
      const identity = generation;
      if (target.animate) {
        try {
          const animation = target.animate(start, to, () => {
            if (!stopped && identity === generation) finish();
          });
          if (identity !== generation) animation.cancel();
          else native = { from: start, to, animation };
          return snapshot;
        } catch {
          paint(start);
        }
      }
      const started = boundary.now();
      const step = () => {
        if (stopped || identity !== generation) return;
        frame = null;
        const time = boundary.now() - started;
        if (time >= duration) {
          finish();
          return;
        }
        paint(interpolate(start, to, time));
        frame = boundary.requestFrame(step);
      };
      frame = boundary.requestFrame(step);
      return snapshot;
    },
    dispose() {
      if (stopped) return;
      stopped = true;
      cancel();
      unsubscribe?.();
      committed = [];
      paint([]);
      target = null;
      snapshot = Object.freeze({
        ...snapshot,
        visible: false,
        items: Object.freeze([]),
      });
    },
  };
}
