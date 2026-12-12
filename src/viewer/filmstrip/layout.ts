/** A strip moves as one coordinate with a small number of local expansions. */
export interface FilmstripShape {
  readonly position: number;
  readonly expansion: number;
  readonly weight: number;
}

export interface FilmstripPose {
  readonly position: number;
  readonly shapes: readonly FilmstripShape[];
  readonly muted?: boolean;
}

export interface FilmstripThumbnail {
  readonly position: number;
  readonly imageId: string | null;
  readonly title: string | null;
  readonly fullWidth: number;
}

export interface FilmstripLayout {
  readonly center: number;
  readonly height: number;
  readonly gap: number;
  readonly lift: number;
  readonly items: readonly FilmstripThumbnail[];
}

export interface FilmstripFrame {
  readonly layout: FilmstripLayout;
  readonly pose: FilmstripPose;
}

export interface FilmstripItem extends FilmstripThumbnail {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly opacity: number;
}

export interface FilmstripTransition {
  readonly layout: FilmstripLayout;
  readonly frames: readonly {
    readonly offset: number;
    readonly pose: FilmstripPose;
  }[];
  readonly duration: number;
  readonly easing: string;
}

export const filmstripDuration = 350;
export const filmstripEasing = "cubic-bezier(0.25, 0.13, 0.26, 0.98)";

export function filmstripProgress(milliseconds: number) {
  const x = Math.max(0, Math.min(1, milliseconds / filmstripDuration));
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

export function mixFilmstrip(
  from: FilmstripPose,
  to: FilmstripPose,
  progress: number,
): FilmstripPose {
  const mix = (a: number, b: number) => a + (b - a) * progress;
  const positions = new Set(
    [...from.shapes, ...to.shapes].map((shape) => shape.position),
  );
  return {
    position: mix(from.position, to.position),
    muted: to.muted,
    shapes: [...positions]
      .sort((a, b) => a - b)
      .map((position) => {
        const a = from.shapes.find((shape) => shape.position === position);
        const b = to.shapes.find((shape) => shape.position === position);
        return {
          position,
          expansion: mix(a?.expansion ?? 0, b?.expansion ?? 0),
          weight: mix(a?.weight ?? 0, b?.weight ?? 0),
        };
      }),
  };
}

/** Projection is for visibility, diagnostics and tests, never an animation transport. */
export function filmstripItem(
  layout: FilmstripLayout,
  pose: FilmstripPose,
  item: FilmstripThumbnail,
): FilmstripItem {
  const normal = layout.height * 0.75;
  let before = 0;
  let total = 0;
  let expansion = 0;
  let weight = 0;
  for (const shape of pose.shapes) {
    total += shape.expansion;
    if (shape.position < item.position) before += shape.expansion;
    if (shape.position === item.position) {
      expansion = shape.expansion;
      weight = shape.weight;
    }
  }
  return {
    ...item,
    x:
      layout.center +
      (item.position - pose.position) * (normal + layout.gap) -
      normal / 2 -
      total / 2 +
      before,
    y: weight ? -layout.lift * weight : 0,
    width: normal + expansion,
    opacity: pose.muted ? 0.65 : 0.65 + 0.35 * weight,
  };
}

export const filmstripItems = ({ layout, pose }: FilmstripFrame) =>
  layout.items.map((item) => filmstripItem(layout, pose, item));

/** Sample a native keyframe plan without reading layout or computed styles. */
export function sampleFilmstrip(
  transition: FilmstripTransition,
  progress: number,
) {
  const frames = transition.frames;
  let index = 1;
  while (index < frames.length - 1 && (frames[index]?.offset ?? 1) < progress)
    index++;
  const a = frames[index - 1];
  const b = frames[index];
  if (!a || !b) throw new Error("Filmstrip motion requires two keyframes.");
  const fraction = Math.max(
    0,
    Math.min(1, (progress - a.offset) / (b.offset - a.offset || 1)),
  );
  return mixFilmstrip(a.pose, b.pose, fraction);
}
