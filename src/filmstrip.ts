import type { ImageMotionBoundary } from "./image-motion";
import type { Spring } from "./spring";
import type { ViewerImage } from "./viewer-session";

export interface FilmstripItem {
  readonly position: number;
  readonly imageId: string | null;
  readonly title: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly fullWidth: number;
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

export interface FilmstripAnimation {
  currentTime(): number;
  cancel(): void;
  /** The native display failed after returning; continue from this elapsed time. */
  onFailure?(recover: (elapsed: number) => void): void;
}

/** The display borrows only geometry. Media references remain with the media owner. */
export interface FilmstripDisplayTarget {
  render(items: readonly FilmstripItem[]): void;
  animateProgress?(
    frames: readonly {
      readonly offset: number;
      readonly items: readonly FilmstripItem[];
    }[],
    spring: Spring,
    finish: () => void,
    itemAt?: (position: number, offset: number) => FilmstripItem,
  ): FilmstripAnimation;
  animate?(
    from: readonly FilmstripItem[],
    to: readonly FilmstripItem[],
    finish: () => void,
  ): FilmstripAnimation;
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
      fullWidth: Math.max(start.fullWidth, item.fullWidth),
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
  let shared = false;
  let touch: {
    coordinate: number;
    origin: number;
    started: number;
    from: Map<number, FilmstripItem>;
    select: (position: number) => void;
    inertia?: {
      started: number;
      from: number;
      velocity: number;
      duration: number;
      target: number;
      animation?: FilmstripAnimation;
    };
  } | null = null;
  let touchDone: (() => void) | null = null;
  let touchSnapping = false;
  let touchImmediate = false;
  const completeTouch = () => {
    const done = touchDone;
    touchDone = null;
    touchSnapping = false;
    done?.();
  };
  const nearestTouch = (coordinate: number) =>
    Math.abs(coordinate - position) <= 0.5 ? position : Math.round(coordinate);
  const snapTouch = (done?: () => void) => {
    if (!touch) {
      done?.();
      return;
    }
    cancel();
    touch = null;
    committed = [];
    touchSnapping = true;
    touchDone = done ?? null;
    changed();
  };
  let totalItems = 0;
  let imageAt: (position: number) => ViewerImage | null = () => null;
  const touchItem = (
    at: number,
    coordinate: number,
    time: number,
    state: NonNullable<typeof touch>,
  ): FilmstripItem => {
    const normal = snapshot.height * 0.75;
    const stride = normal + snapshot.gap;
    const progress = boundary?.reducedMotion()
      ? 1
      : eased(time - state.started);
    const x = snapshot.center + (at - coordinate) * stride - normal / 2;
    const initialX =
      snapshot.center + (at - state.origin) * stride - normal / 2;
    const start = state.from.get(at);
    const image = imageAt(at);
    return {
      position: at,
      imageId: image?.id ?? null,
      title: image?.title ?? null,
      x: x + (start ? start.x - initialX : 0) * (1 - progress),
      y: (start?.y ?? 0) * (1 - progress),
      width: normal + ((start?.width ?? normal) - normal) * (1 - progress),
      fullWidth: start?.fullWidth ?? normal,
      opacity: 0.65,
    };
  };
  const touchItems = (time = boundary?.now() ?? duration) => {
    if (!touch) return rendered;
    const normal = snapshot.height * 0.75;
    const stride = normal + snapshot.gap;
    const firstVisible =
      Math.floor(touch.coordinate - (snapshot.center + normal / 2) / stride) +
      1;
    const lastVisible =
      Math.ceil(touch.coordinate + (snapshot.center + normal / 2) / stride) - 1;
    const items: FilmstripItem[] = [];
    for (
      let at = Math.max(1, firstVisible - 5);
      at <= Math.min(totalItems, lastVisible + 5);
      at++
    ) {
      items.push(touchItem(at, touch.coordinate, time, touch));
    }
    return items;
  };
  const presentTouch = (time?: number) => {
    if (!touch) return;
    const items = touchItems(time);
    const windowChanged =
      items.length !== snapshot.items.length ||
      items.some(
        (item, index) => item.position !== snapshot.items[index]?.position,
      );
    paint(items);
    snapshot = Object.freeze({ ...snapshot, items: Object.freeze(items) });
    if (windowChanged) changed();
  };
  const queueTouch = () => {
    if (!boundary || frame !== null) return;
    const identity = generation;
    frame = boundary.requestFrame(() => {
      frame = null;
      if (identity !== generation || !touch) return;
      const inertia = touch.inertia;
      if (inertia) {
        const elapsed = Math.min(
          inertia.duration,
          inertia.animation?.currentTime() ?? boundary.now() - inertia.started,
        );
        touch.coordinate =
          inertia.from +
          (inertia.velocity / 3) * (1 - Math.exp((-3 * elapsed) / 1000));
        const next =
          elapsed >= inertia.duration
            ? inertia.target
            : nearestTouch(touch.coordinate);
        if (next !== position) touch.select(next);
        presentTouch();
        if (elapsed >= inertia.duration) {
          const done = touchDone;
          touchDone = null;
          snapTouch(done ?? undefined);
          return;
        }
      }
      presentTouch();
      if (touch.inertia || boundary.now() - touch.started < duration)
        queueTouch();
    });
  };
  let sharedOrigin = 0;
  let sharedDelta = 0;
  let sharedTotal = 0;
  let sharedStart: readonly FilmstripItem[] = [];
  let sharedLayout: ((selected: number) => readonly FilmstripItem[]) | null =
    null;
  const sharedWindow = (items: readonly FilmstripItem[]) => {
    const visible = items.filter(
      (item) => item.x < snapshot.center * 2 && item.x + item.width > 0,
    );
    const first = (visible[0]?.position ?? 1) - 5;
    const last = (visible.at(-1)?.position ?? sharedTotal) + 5;
    return items.filter(
      (item) => item.position >= first && item.position <= last,
    );
  };
  const sharedItems = (delta: number) => {
    if (!sharedLayout) return rendered;
    const lower = Math.floor(delta);
    const upper = Math.ceil(delta);
    const mapped = (step: number) =>
      ((((sharedOrigin - 1 + step) % sharedTotal) + sharedTotal) %
        sharedTotal) +
      1;
    const lowerPosition = mapped(lower);
    const upperPosition = mapped(upper);
    if (
      Math.floor((sharedOrigin - 1 + lower) / sharedTotal) !==
      Math.floor((sharedOrigin - 1 + upper) / sharedTotal)
    )
      return sharedWindow(sharedLayout(position));
    const fromItems = lower === 0 ? sharedStart : sharedLayout(lowerPosition);
    const to = upper === 0 ? sharedStart : sharedLayout(upperPosition);
    const from = new Map(fromItems.map((item) => [item.position, item]));
    const progress = delta - lower;
    return sharedWindow(
      to.map((item) => {
        const start = from.get(item.position) ?? item;
        const mix = (a: number, b: number) => a + (b - a) * progress;
        return {
          ...item,
          x: mix(start.x, item.x),
          y: mix(start.y, item.y),
          width: mix(start.width, item.width),
          fullWidth: Math.max(start.fullWidth, item.fullWidth),
          opacity: mix(start.opacity, item.opacity),
        };
      }),
    );
  };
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
    touch?.inertia?.animation?.cancel();
    if (touch?.inertia) touch.inertia.animation = undefined;
  };
  const finish = (notify = true) => {
    const extra = snapshot.items.length !== committed.length;
    cancel();
    paint(committed);
    snapshot = Object.freeze({ ...snapshot, items: committed });
    completeTouch();
    if (notify && extra) changed();
  };
  const unsubscribe = boundary?.subscribeInterruption?.(() => finish());
  const takeTouch = () => {
    if (!touch) return;
    const inertia = touch.inertia;
    if (inertia?.animation) {
      const elapsed = Math.min(
        inertia.duration,
        inertia.animation.currentTime(),
      );
      touch.coordinate =
        inertia.from +
        (inertia.velocity / 3) * (1 - Math.exp((-3 * elapsed) / 1000));
      const next =
        elapsed >= inertia.duration
          ? inertia.target
          : nearestTouch(touch.coordinate);
      if (next !== position) touch.select(next);
      presentTouch(inertia.started + elapsed);
    }
    cancel();
    touch.inertia = undefined;
  };
  return {
    getSnapshot: () => snapshot,
    holdTouch() {
      touchDone = null;
      if (!touch) return null;
      takeTouch();
      touch.from = new Map(rendered.map((item) => [item.position, item]));
      touch.origin = touch.coordinate;
      touch.started = boundary?.now() ?? 0;
      touchDone = null;
      return touch.coordinate;
    },
    beginTouch(select: (position: number) => void) {
      if (native)
        paint(
          interpolate(native.from, native.to, native.animation.currentTime()),
        );
      cancel();
      touchDone = null;
      touchSnapping = false;
      const selected = rendered.find((item) => item.position === position);
      const coordinate =
        position +
        (snapshot.center -
          (selected ? selected.x + selected.width / 2 : snapshot.center)) /
          (snapshot.height * 0.75 + snapshot.gap);
      touch = {
        coordinate,
        origin: coordinate,
        started: boundary?.now() ?? 0,
        from: new Map(rendered.map((item) => [item.position, item])),
        select,
      };
      queueTouch();
      return coordinate;
    },
    dragTouch(coordinate: number) {
      if (!touch) return coordinate;
      touch.coordinate = Math.max(1, Math.min(totalItems, coordinate));
      const nearest = nearestTouch(touch.coordinate);
      if (nearest !== position) touch.select(nearest);
      queueTouch();
      return touch.coordinate;
    },
    endTouch(immediate = false) {
      if (!touch && !touchSnapping) return false;
      if (!touch) finish();
      else {
        takeTouch();
        const done = touchDone;
        touchDone = null;
        touchImmediate = immediate;
        snapTouch(done ?? undefined);
        touchImmediate = false;
      }
      return true;
    },
    releaseTouch(velocity: number, done: () => void) {
      if (!touch) {
        if (touchSnapping) touchDone = done;
        else done();
        return;
      }
      const prediction = Math.max(
        1,
        Math.min(totalItems, touch.coordinate + velocity / 3),
      );
      const finalPosition =
        Math.abs((prediction % 1) - 0.5) < 1e-9 &&
        Math.abs(prediction - position) > 0.5
          ? velocity > 0
            ? Math.floor(prediction)
            : Math.ceil(prediction)
          : nearestTouch(prediction);
      if (
        !boundary ||
        boundary.reducedMotion() ||
        !velocity ||
        finalPosition === position
      ) {
        snapTouch(done);
        return;
      }
      const edge = finalPosition - Math.sign(velocity) * 0.5;
      const seconds =
        -Math.log(1 - ((edge - touch.coordinate) * 3) / velocity) / 3;
      touch.inertia = {
        started: boundary.now(),
        from: touch.coordinate,
        velocity,
        duration: Math.max(0, seconds * 1000),
        target: finalPosition,
      };
      touchDone = done;
      if (target?.animateProgress && touch.inertia.duration > 0) {
        const state = touch;
        const inertia = touch.inertia;
        const sample = (time: number) => ({
          position:
            inertia.from +
            (velocity / 3) *
              (1 - Math.exp((-3 * Math.min(time, inertia.duration)) / 1000)),
          velocity:
            velocity * Math.exp((-3 * Math.min(time, inertia.duration)) / 1000),
        });
        const end = sample(inertia.duration).position;
        const trajectory: Spring = {
          duration: inertia.duration,
          low: Math.min(inertia.from, end),
          high: Math.max(inertia.from, end),
          easing: "linear(0, 1)",
          sample,
        };
        const frames: { offset: number; items: readonly FilmstripItem[] }[] = [
          { offset: 0, items: rendered },
        ];
        for (let time = 8; time < inertia.duration; time += 8)
          frames.push({ offset: time / inertia.duration, items: [] });
        frames.push({ offset: 1, items: [] });
        try {
          const identity = generation;
          inertia.animation = target.animateProgress(
            frames,
            trajectory,
            () => {
              if (generation !== identity || touch !== state) return;
              state.coordinate = end;
              if (position !== inertia.target) state.select(inertia.target);
              presentTouch();
              const done = touchDone;
              touchDone = null;
              snapTouch(done ?? undefined);
            },
            (at, offset) =>
              touchItem(
                at,
                sample(offset * inertia.duration).position,
                inertia.started + offset * inertia.duration,
                state,
              ),
          );
          inertia.animation.onFailure?.((elapsed) => {
            if (generation !== identity || touch !== state) return;
            inertia.animation = undefined;
            inertia.started = boundary.now() - elapsed;
            state.coordinate = sample(elapsed).position;
            presentTouch(inertia.started + elapsed);
            queueTouch();
          });
        } catch {
          presentTouch();
        }
      }
      queueTouch();
    },
    beginShared(origin: number, total: number) {
      if (native)
        paint(
          interpolate(native.from, native.to, native.animation.currentTime()),
        );
      cancel();
      shared = true;
      sharedDelta = 0;
      sharedOrigin = origin;
      sharedTotal = total;
      sharedStart = rendered;
    },
    retargetShared(nextPosition: number, total: number, direction: number) {
      if (!sharedLayout) return;
      if (snapshot.visible && (nextPosition - position) * direction < 0) {
        paint(sharedWindow(sharedLayout(nextPosition)));
      }
      position = nextPosition;
      sharedTotal = total;
      snapshot = Object.freeze({ ...snapshot, items: Object.freeze(rendered) });
    },
    presentShared(delta: number) {
      if (!shared) return;
      sharedDelta = delta;
      if (!snapshot.visible) return;
      const items = sharedItems(delta);
      paint(items);
      if (
        items.length !== snapshot.items.length ||
        items.some(
          (item, index) => item.position !== snapshot.items[index]?.position,
        )
      ) {
        snapshot = Object.freeze({ ...snapshot, items: Object.freeze(items) });
        changed();
      }
    },
    animateShared(spring: Spring, finish: () => void) {
      if (!shared || !target?.animateProgress)
        throw new Error("Shared filmstrip animations are unavailable.");
      const values = [spring.low];
      for (let value = Math.floor(spring.low) + 1; value < spring.high; value++)
        values.push(value);
      values.push(spring.high);
      return target.animateProgress(
        values.map((value, index) => ({
          offset:
            spring.high === spring.low
              ? index
              : (value - spring.low) / (spring.high - spring.low),
          items: sharedItems(value),
        })),
        spring,
        finish,
      );
    },
    endShared() {
      shared = false;
      finish(false);
    },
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
      imageAtPosition: (position: number) => ViewerImage | null,
      animate = true,
      currentDimensions: {
        readonly width: number;
        readonly height: number;
      } | null = null,
    ) {
      if (
        stopped ||
        (shared && snapshot.visible === (visible && total > 1 && width > 0))
      )
        return snapshot;
      totalItems = total;
      imageAt = imageAtPosition;
      if (touch) {
        position = nextPosition;
        presentTouch();
        return snapshot;
      }
      const height = wide ? 56 : 46;
      const gap = wide ? 8 : 6;
      const lift = wide ? 8 : 6;
      const normal = height * 0.75;
      const selected =
        currentDimensions ?? imageAt(nextPosition)?.visual_files?.[0];
      const itemAt = (at: number, chosen = nextPosition): FilmstripItem => {
        const selectedSize =
          chosen === nextPosition
            ? selected
            : imageAt(chosen)?.visual_files?.[0];
        const chosenAspect =
          selectedSize && selectedSize.width > 0 && selectedSize.height > 0
            ? selectedSize.width / selectedSize.height
            : 0.75;
        const chosenWidth =
          height * Math.max(0.75, Math.min(16 / 9, chosenAspect));
        const image = imageAt(at);
        const dimensions =
          at === chosen ? selectedSize : image?.visual_files?.[0];
        const aspect =
          dimensions && dimensions.width > 0 && dimensions.height > 0
            ? dimensions.width / dimensions.height
            : 0.75;
        const itemWidth = at === chosen ? chosenWidth : normal;
        const center =
          width / 2 +
          (at - chosen) * (normal + gap) +
          (at < chosen
            ? -(chosenWidth - normal) / 2
            : at > chosen
              ? (chosenWidth - normal) / 2
              : 0);
        return Object.freeze({
          position: at,
          imageId: image?.id ?? null,
          title: image?.title ?? null,
          x: center - itemWidth / 2,
          y: at === chosen ? -lift : 0,
          width: itemWidth,
          fullWidth: height * Math.max(0.75, Math.min(16 / 9, aspect)),
          opacity: at === chosen ? 1 : 0.65,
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
      sharedLayout = (chosen) => {
        const radius = Math.ceil(width / 2 / (normal + gap)) + 7;
        const list: FilmstripItem[] = [];
        for (
          let at = Math.max(1, chosen - radius);
          at <= Math.min(total, chosen + radius);
          at++
        )
          list.push(itemAt(at, chosen));
        return list;
      };
      if (shared) sharedStart = sharedLayout(sharedOrigin);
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
      if (shared) {
        paint(shown ? sharedItems(sharedDelta) : []);
        snapshot = Object.freeze({
          ...snapshot,
          items: Object.freeze(rendered),
        });
        return snapshot;
      }
      if (
        !animate ||
        touchImmediate ||
        layoutChanged ||
        !from.length ||
        !items.length ||
        !target ||
        !boundary ||
        boundary.reducedMotion() ||
        Math.abs(nextPosition - previousPosition) * (normal + gap) > width
      ) {
        paint(committed);
        completeTouch();
        return snapshot;
      }
      // Match the prototype: only the entering tile and the strongest outgoing
      // shape survive takeover. Older shapes return to rest immediately.
      const outgoing = from
        .filter((item) => item.position !== nextPosition && item.y < -0.00001)
        .sort((a, b) => a.y - b.y)[0]?.position;
      const retired = from.filter(
        (item) => item.position !== nextPosition && item.position !== outgoing,
      );
      const removedWidth = retired.reduce(
        (sum, item) => sum + item.width - normal,
        0,
      );
      let precedingWidth = 0;
      const previous = from.map((item) => {
        const keep =
          item.position === nextPosition || item.position === outgoing;
        const start = {
          ...item,
          x: item.x + removedWidth / 2 - precedingWidth,
          ...(keep ? {} : { width: normal, y: 0, opacity: 0.65 }),
        };
        if (!keep) precedingWidth += item.width - normal;
        return start;
      });
      const retained = previous.filter(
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
        .map((at) => itemAt(at));
      const old = new Map(previous.map((item) => [item.position, item]));
      // Newly exposed neighbors join the same in-flight strip coordinate as the
      // retained window. Starting each from its destination plus one stride leaves
      // a different residual offset after every interruption and fragments motion.
      const reference = previous[0];
      const extraBefore = (at: number) =>
        previous.reduce(
          (sum, item) => sum + (item.position < at ? item.width - normal : 0),
          0,
        );
      const origin = reference
        ? reference.x -
          reference.position * (normal + gap) -
          extraBefore(reference.position)
        : 0;
      const start = to.map(
        (item) =>
          old.get(item.position) ?? {
            ...item,
            x:
              origin +
              item.position * (normal + gap) +
              extraBefore(item.position),
            width: normal,
            y: 0,
            opacity: 0.65,
          },
      );
      snapshot = Object.freeze({ ...snapshot, items: Object.freeze(to) });
      paint(start);
      const identity = generation;
      let started = boundary.now();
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
      if (target.animate) {
        try {
          const animation = target.animate(start, to, () => {
            if (!stopped && identity === generation) finish();
          });
          if (identity !== generation) animation.cancel();
          else {
            native = { from: start, to, animation };
            animation.onFailure?.((elapsed) => {
              if (stopped || identity !== generation) return;
              native = null;
              started = boundary.now() - elapsed;
              paint(interpolate(start, to, elapsed));
              frame = boundary.requestFrame(step);
            });
          }
          return snapshot;
        } catch {
          paint(start);
        }
      }
      frame = boundary.requestFrame(step);
      return snapshot;
    },
    dispose() {
      if (stopped) return;
      stopped = true;
      touch = null;
      touchDone = null;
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
