import {
  type FilmstripFrame,
  type FilmstripItem,
  type FilmstripLayout,
  type FilmstripPose,
  type FilmstripThumbnail,
  type FilmstripTransition,
  filmstripDuration,
  filmstripEasing,
  filmstripItem,
  filmstripItems,
  filmstripProgress,
  mixFilmstrip,
  sampleFilmstrip,
} from "./filmstrip-layout";
import type { ImageMotionBoundary } from "./image-motion";
import { positiveDimensions, primaryFile } from "./primary-file";
import type { Spring } from "./spring";
import type { ViewerImage } from "./viewer-session";

export type { FilmstripItem } from "./filmstrip-layout";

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
  onFailure?(recover: (elapsed: number) => void): void;
}
/** The browser receives explicit motion, not a window of inferred trajectories. */
export interface FilmstripDisplayTarget {
  render(frame: FilmstripFrame): void;
  animate?(
    transition: FilmstripTransition,
    finish: () => void,
  ): FilmstripAnimation;
}

export function createFilmstrip(
  boundary?: ImageMotionBoundary,
  changed: () => void = () => {},
) {
  let layout: FilmstripLayout = {
    center: 0,
    height: 46,
    gap: 6,
    lift: 6,
    items: [],
  };
  let snapshot: FilmstripSnapshot = {
    ...layout,
    visible: false,
    bottom: 12,
    items: [],
  };
  let pose: FilmstripPose = { position: 0, shapes: [] };
  let destination = pose;
  let position = 0;
  let total = 0;
  let stopped = false;
  let imageAt: (position: number) => ViewerImage | null = () => null;
  let dimensions: { readonly width: number; readonly height: number } | null =
    null;
  let dimensionsPosition = 0;
  let target: FilmstripDisplayTarget | null = null;
  let raf: number | null = null;
  let generation = 0;
  let motion: {
    from: FilmstripPose;
    to: FilmstripPose;
    started: number;
    native?: FilmstripAnimation;
  } | null = null;
  let done: (() => void) | null = null;
  let snapping = false;
  let immediate = false;
  let shared: {
    origin: number;
    total: number;
    start: FilmstripPose;
    delta: number;
  } | null = null;
  type Inertia = {
    from: number;
    velocity: number;
    duration: number;
    destination: number;
    started: number;
    native?: FilmstripAnimation;
    plan?: FilmstripTransition;
  };
  let touch: {
    coordinate: number;
    origin: FilmstripPose;
    started: number;
    select: (position: number) => void;
    inertia?: Inertia;
  } | null = null;
  const now = () => boundary?.now() ?? 0;
  const stride = () => layout.height * 0.75 + layout.gap;
  const thumbnail = (at: number): FilmstripThumbnail => {
    const image = imageAt(at);
    const size =
      at === dimensionsPosition && dimensions
        ? positiveDimensions(dimensions)
        : primaryFile(image).dimensions;
    const ratio = size ? size.width / size.height : 0.75;
    return {
      position: at,
      imageId: image?.id ?? null,
      title: image?.title ?? null,
      fullWidth: layout.height * Math.max(0.75, Math.min(16 / 9, ratio)),
    };
  };
  const selected = (at: number): FilmstripPose => ({
    position: at,
    shapes: [
      {
        position: at,
        expansion: thumbnail(at).fullWidth - layout.height * 0.75,
        weight: 1,
      },
    ],
  });
  const paint = (next: FilmstripPose) => {
    pose = next;
    target?.render({ layout, pose });
  };
  // Five neighbors bound media demand independently of the browser's fixed slots.
  const windowFor = (at: FilmstripPose) => {
    const radius = Math.ceil(layout.center / stride()) + 3;
    const visible: number[] = [];
    for (
      let i = Math.max(1, Math.floor(at.position) - radius);
      i <= Math.min(total, Math.ceil(at.position) + radius);
      i++
    ) {
      const item = filmstripItem(layout, at, thumbnail(i));
      if (item.x < layout.center * 2 && item.x + item.width > 0)
        visible.push(i);
    }
    return {
      first: Math.max(1, (visible[0] ?? Math.round(at.position)) - 5),
      last: Math.min(total, (visible.at(-1) ?? Math.round(at.position)) + 5),
    };
  };
  const sameItem = (a: FilmstripItem, b: FilmstripItem | undefined) =>
    b &&
    a.position === b.position &&
    a.imageId === b.imageId &&
    a.title === b.title &&
    a.fullWidth === b.fullWidth &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.opacity === b.opacity;
  const publish = (at: FilmstripPose) => {
    const items = snapshot.visible ? filmstripItems({ layout, pose: at }) : [];
    if (
      items.length === snapshot.items.length &&
      items.every((item, i) => sameItem(item, snapshot.items[i]))
    )
      return false;
    snapshot = { ...snapshot, items };
    return true;
  };
  const cover = (at: FilmstripPose, other?: FilmstripPose, refresh = false) => {
    const a = windowFor(at),
      b = other ? windowFor(other) : a;
    const first = Math.min(a.first, b.first),
      last = Math.max(a.last, b.last);
    if (
      !refresh &&
      layout.items[0]?.position === first &&
      layout.items.at(-1)?.position === last
    )
      return false;
    const items: FilmstripThumbnail[] = [];
    if (snapshot.visible)
      for (let i = first; i <= last; i++) {
        const item = thumbnail(i);
        // Decoded dimensions can precede metadata; keep the outgoing crop intact.
        const fullWidth = Math.max(
          item.fullWidth,
          ...[...at.shapes, ...(other?.shapes ?? [])]
            .filter((s) => s.position === i)
            .map((s) => s.expansion + layout.height * 0.75),
        );
        items.push(
          fullWidth === item.fullWidth ? item : { ...item, fullWidth },
        );
      }
    if (
      items.length === layout.items.length &&
      items.every((item, i) => {
        const old = layout.items[i];
        return (
          old &&
          item.position === old.position &&
          item.imageId === old.imageId &&
          item.title === old.title &&
          item.fullWidth === old.fullWidth
        );
      })
    )
      return false;
    layout = { ...layout, items };
    return true;
  };
  const cancel = () => {
    generation++;
    if (raf !== null) boundary?.cancelFrame(raf);
    raf = null;
    motion?.native?.cancel();
    motion = null;
    touch?.inertia?.native?.cancel();
    if (touch?.inertia) touch.inertia.native = undefined;
  };
  const complete = () => {
    const callback = done;
    done = null;
    snapping = false;
    callback?.();
  };
  const finish = (notify = true) => {
    cancel();
    cover(destination);
    paint(destination);
    const updated = publish(destination);
    complete();
    if (notify && updated) changed();
  };
  const takeMotion = () => {
    if (motion?.native)
      pose = mixFilmstrip(
        motion.from,
        motion.to,
        filmstripProgress(motion.native.currentTime()),
      );
    cancel();
  };
  const startMotion = (from: FilmstripPose, to: FilmstripPose) => {
    const identity = generation;
    const state: NonNullable<typeof motion> = { from, to, started: now() };
    motion = state;
    paint(from);
    const step = () => {
      raf = null;
      if (stopped || generation !== identity) return;
      const elapsed = now() - state.started;
      if (elapsed >= filmstripDuration) {
        finish();
        return;
      }
      paint(mixFilmstrip(from, to, filmstripProgress(elapsed)));
      raf = boundary?.requestFrame(step) ?? null;
    };
    if (target?.animate)
      try {
        const native = target.animate(
          {
            layout,
            frames: [
              { offset: 0, pose: from },
              { offset: 1, pose: to },
            ],
            duration: filmstripDuration,
            easing: filmstripEasing,
          },
          () => {
            if (generation === identity && !stopped) finish();
          },
        );
        if (generation !== identity) native.cancel();
        else {
          state.native = native;
          native.onFailure?.((elapsed) => {
            if (generation !== identity || stopped) return;
            state.native = undefined;
            state.started = now() - elapsed;
            paint(mixFilmstrip(from, to, filmstripProgress(elapsed)));
            raf = boundary?.requestFrame(step) ?? null;
          });
        }
        return;
      } catch {
        /* The same trajectory runs on the frame scheduler. */
      }
    raf = boundary?.requestFrame(step) ?? null;
  };
  const nearest = (coordinate: number) =>
    Math.abs(coordinate - position) <= 0.5 ? position : Math.round(coordinate);
  const touchPose = (coordinate: number, time = now()): FilmstripPose => {
    if (!touch) return pose;
    const progress = boundary?.reducedMotion()
      ? 1
      : filmstripProgress(time - touch.started);
    return {
      ...mixFilmstrip(
        touch.origin,
        { position: touch.origin.position, shapes: [], muted: true },
        progress,
      ),
      position: coordinate,
    };
  };
  const presentTouch = (time?: number, refresh = false) => {
    if (!touch) return;
    const clock = touch.inertia?.native;
    const elapsedTime =
      time ??
      (clock && touch.inertia
        ? touch.inertia.started + clock.currentTime()
        : now());
    const next = touch.inertia?.plan
      ? sampleFilmstrip(
          touch.inertia.plan,
          (elapsedTime - touch.inertia.started) / touch.inertia.duration,
        )
      : touchPose(touch.coordinate, elapsedTime);
    const first = layout.items[0]?.position;
    const last = layout.items.at(-1)?.position;
    cover(next, undefined, refresh);
    const windowChanged =
      first !== layout.items[0]?.position ||
      last !== layout.items.at(-1)?.position;
    paint(next);
    publish(next);
    if (windowChanged) changed();
  };
  const snapTouch = (callback?: () => void) => {
    if (!touch) {
      callback?.();
      return;
    }
    cancel();
    touch = null;
    snapping = true;
    done = callback ?? null;
    destination = { position: Number.NaN, shapes: [] };
    changed();
  };
  const inertiaCoordinate = (inertia: Inertia, elapsed: number) =>
    inertia.plan
      ? sampleFilmstrip(inertia.plan, elapsed / inertia.duration).position
      : inertia.from +
        (inertia.velocity / 3) *
          (1 - Math.exp((-3 * Math.min(elapsed, inertia.duration)) / 1000));
  const queueTouch = () => {
    if (!boundary || raf !== null) return;
    const identity = generation;
    raf = boundary.requestFrame(() => {
      raf = null;
      if (stopped || generation !== identity || !touch) return;
      const inertia = touch.inertia;
      if (inertia) {
        const elapsed =
          inertia.native?.currentTime() ?? now() - inertia.started;
        touch.coordinate = inertiaCoordinate(inertia, elapsed);
        const next =
          elapsed >= inertia.duration
            ? inertia.destination
            : nearest(touch.coordinate);
        if (next !== position) touch.select(next);
        presentTouch(inertia.started + elapsed);
        if (elapsed >= inertia.duration) {
          const callback = done;
          done = null;
          snapTouch(callback ?? undefined);
          return;
        }
      } else presentTouch();
      if (
        touch?.inertia ||
        (touch && now() - touch.started < filmstripDuration)
      )
        queueTouch();
    });
  };
  const takeTouch = () => {
    if (!touch) return;
    const inertia = touch.inertia;
    if (inertia) {
      const elapsed = inertia.native?.currentTime() ?? now() - inertia.started;
      touch.coordinate = inertiaCoordinate(inertia, elapsed);
      const next =
        elapsed >= inertia.duration
          ? inertia.destination
          : nearest(touch.coordinate);
      if (next !== position) touch.select(next);
      presentTouch(inertia.started + elapsed);
    }
    cancel();
    touch.inertia = undefined;
  };
  const sharedPose = (delta: number): FilmstripPose => {
    if (!shared) return pose;
    const state = shared;
    const map = (step: number) =>
      ((((state.origin - 1 + step) % state.total) + state.total) %
        state.total) +
      1;
    const low = Math.floor(delta),
      high = Math.ceil(delta);
    if (
      Math.floor((state.origin - 1 + low) / state.total) !==
      Math.floor((state.origin - 1 + high) / state.total)
    )
      return selected(position);
    return mixFilmstrip(
      low === 0 ? state.start : selected(map(low)),
      high === 0 ? state.start : selected(map(high)),
      delta - low,
    );
  };
  const unsubscribe = boundary?.subscribeInterruption?.(() => finish());
  return {
    getSnapshot: () => snapshot,
    holdTouch() {
      done = null;
      if (!touch) return null;
      takeTouch();
      touch.origin = pose;
      touch.started = now();
      return touch.coordinate;
    },
    beginTouch(select: (position: number) => void) {
      takeMotion();
      done = null;
      snapping = false;
      touch = {
        coordinate: pose.position,
        origin: pose,
        started: now(),
        select,
      };
      queueTouch();
      return touch.coordinate;
    },
    dragTouch(coordinate: number) {
      if (!touch) return coordinate;
      touch.coordinate = Math.max(1, Math.min(total, coordinate));
      const next = nearest(touch.coordinate);
      if (next !== position) touch.select(next);
      queueTouch();
      return touch.coordinate;
    },
    endTouch(settleImmediately = false) {
      if (!touch && !snapping) return false;
      if (!touch) finish();
      else {
        takeTouch();
        const callback = done;
        done = null;
        immediate = settleImmediately;
        snapTouch(callback ?? undefined);
        immediate = false;
      }
      return true;
    },
    releaseTouch(velocity: number, callback: () => void) {
      if (!touch) {
        if (snapping) done = callback;
        else callback();
        return;
      }
      const prediction = Math.max(
        1,
        Math.min(total, touch.coordinate + velocity / 3),
      );
      const finalPosition =
        Math.abs((prediction % 1) - 0.5) < 1e-9 &&
        Math.abs(prediction - position) > 0.5
          ? velocity > 0
            ? Math.floor(prediction)
            : Math.ceil(prediction)
          : nearest(prediction);
      if (
        !boundary ||
        boundary.reducedMotion() ||
        !velocity ||
        finalPosition === position
      ) {
        snapTouch(callback);
        return;
      }
      const edge = finalPosition - Math.sign(velocity) * 0.5;
      const duration = Math.max(
        0,
        (-Math.log(1 - ((edge - touch.coordinate) * 3) / velocity) / 3) * 1000,
      );
      const inertia: Inertia = {
        from: touch.coordinate,
        velocity,
        duration,
        destination: finalPosition,
        started: now(),
      };
      touch.inertia = inertia;
      done = callback;
      if (target?.animate && duration > 0) {
        const state = touch,
          identity = generation;
        const frames: { offset: number; pose: FilmstripPose }[] = [];
        for (let time = 0; time < duration; time += 8)
          frames.push({
            offset: time / duration,
            pose: touchPose(
              inertiaCoordinate(inertia, time),
              inertia.started + time,
            ),
          });
        frames.push({
          offset: 1,
          pose: touchPose(
            inertiaCoordinate(inertia, duration),
            inertia.started + duration,
          ),
        });
        inertia.plan = { layout, frames, duration, easing: "linear" };
        try {
          inertia.native = target.animate(inertia.plan, () => {
            if (generation !== identity || touch !== state) return;
            state.coordinate = inertiaCoordinate(inertia, duration);
            if (position !== finalPosition) state.select(finalPosition);
            presentTouch(inertia.started + duration);
            const callback = done;
            done = null;
            snapTouch(callback ?? undefined);
          });
          inertia.native.onFailure?.((elapsed) => {
            if (generation !== identity || touch !== state) return;
            inertia.native = undefined;
            inertia.started = now() - elapsed;
            state.coordinate = inertiaCoordinate(inertia, elapsed);
            presentTouch(inertia.started + elapsed);
            queueTouch();
          });
        } catch {
          /* Touch tracking already owns the frame fallback. */
        }
      }
      queueTouch();
    },
    beginShared(origin: number, count: number) {
      takeMotion();
      shared = { origin, total: count, start: pose, delta: 0 };
    },
    retargetShared(nextPosition: number, count: number, direction: number) {
      if (!shared) return;
      shared.total = count;
      if (snapshot.visible && (nextPosition - position) * direction < 0) {
        const next = selected(nextPosition);
        cover(next);
        paint(next);
      }
      position = nextPosition;
      destination = selected(position);
      publish(pose);
    },
    presentShared(delta: number) {
      if (!shared) return;
      shared.delta = delta;
      if (!snapshot.visible) return;
      const next = sharedPose(delta),
        updated = cover(next);
      paint(next);
      if (updated) {
        publish(next);
        changed();
      }
    },
    animateShared(spring: Spring, callback: () => void) {
      if (!shared || !target?.animate)
        throw new Error("Shared filmstrip animations are unavailable.");
      const values = [spring.low];
      for (let value = Math.floor(spring.low) + 1; value < spring.high; value++)
        values.push(value);
      values.push(spring.high);
      return target.animate(
        {
          layout,
          duration: spring.duration,
          easing: spring.easing,
          frames: values.map((value, i) => ({
            offset:
              spring.high === spring.low
                ? i
                : (value - spring.low) / (spring.high - spring.low),
            pose: sharedPose(value),
          })),
        },
        callback,
      );
    },
    endShared() {
      shared = null;
      destination = selected(position);
      finish(false);
    },
    attach(display: FilmstripDisplayTarget) {
      target = display;
      paint(pose);
      return () => {
        if (target === display) {
          finish(false);
          target = null;
        }
      };
    },
    update(
      nextPosition: number,
      count: number,
      width: number,
      wide: boolean,
      visible: boolean,
      images: (position: number) => ViewerImage | null,
      animate = true,
      currentDimensions: {
        readonly width: number;
        readonly height: number;
      } | null = null,
    ) {
      if (stopped) return snapshot;
      const shown = visible && count > 1 && width > 0;
      if (shared && snapshot.visible === shown) return snapshot;
      total = count;
      imageAt = images;
      dimensions = currentDimensions;
      // Shared swipes retarget selection before refreshing media dimensions.
      // Keep the cached dimensions attached to the image they describe.
      dimensionsPosition = nextPosition;
      const previousPosition = position;
      position = nextPosition;
      const height = wide ? 56 : 46;
      const resized =
        layout.center !== width / 2 ||
        layout.height !== height ||
        snapshot.visible !== shown;
      if (resized) {
        takeMotion();
        layout = {
          ...layout,
          center: width / 2,
          height,
          gap: wide ? 8 : 6,
          lift: wide ? 8 : 6,
        };
        snapshot = {
          ...snapshot,
          ...layout,
          visible: shown,
          bottom: wide ? 15 : 12,
          items: snapshot.items,
        };
      }
      if (touch && shown && !resized) {
        presentTouch(undefined, true);
        return snapshot;
      }
      if (touch && resized) {
        cancel();
        touch = null;
        complete();
      }
      const next = selected(position);
      const same =
        destination.position === next.position &&
        destination.shapes[0]?.expansion === next.shapes[0]?.expansion;
      if (same && !resized) {
        if (cover(destination, motion?.from, true)) {
          publish(destination);
          paint(pose);
        }
        return snapshot;
      }
      takeMotion();
      destination = next;
      if (
        !animate ||
        immediate ||
        resized ||
        !layout.items.length ||
        !shown ||
        !target ||
        !boundary ||
        boundary.reducedMotion() ||
        Math.abs(position - previousPosition) * stride() > width
      ) {
        cover(next, undefined, true);
        paint(next);
        publish(next);
        complete();
        return snapshot;
      }
      // The prototype retains only the incoming and strongest outgoing shape.
      const outgoing = pose.shapes
        .filter((shape) => shape.position !== position)
        .sort((a, b) => b.weight - a.weight)[0];
      const from = {
        ...pose,
        shapes: pose.shapes.filter(
          (shape) => shape.position === position || shape === outgoing,
        ),
      };
      cover(next, from, true);
      publish(next);
      startMotion(from, next);
      return snapshot;
    },
    dispose() {
      if (stopped) return;
      stopped = true;
      cancel();
      touch = null;
      shared = null;
      done = null;
      unsubscribe?.();
      layout = { ...layout, items: [] };
      paint({ position, shapes: [] });
      target = null;
      snapshot = { ...snapshot, visible: false, items: [] };
    },
  };
}
