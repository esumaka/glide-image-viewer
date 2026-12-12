import type { MediaSnapshot } from "../media/resources";

export type ViewMode = "fit-window" | "fit-width" | "fit-height" | "original";
export type Rotation = 0 | -90 | 90 | 180;
export type ImageViewCommand =
  | {
      readonly type: "double-zoom";
      readonly source: "pointer";
      readonly anchor: { readonly x: number; readonly y: number };
    }
  | {
      readonly type:
        | "zoom-in"
        | "zoom-out"
        | "reset-zoom"
        | "actual-size"
        | "toggle-zoom-lock";
      readonly source: "button" | "menu" | "wheel";
      readonly anchor?: { readonly x: number; readonly y: number };
    }
  | {
      readonly type: "set-view-mode";
      readonly mode: ViewMode;
      readonly source: "button" | "menu";
    }
  | {
      readonly type: "set-rotation";
      readonly rotation: Rotation;
      readonly source: "button" | "menu";
    };
export function isImageViewCommand(command: {
  readonly type: string;
}): command is ImageViewCommand {
  return [
    "double-zoom",
    "zoom-in",
    "zoom-out",
    "reset-zoom",
    "actual-size",
    "set-view-mode",
    "set-rotation",
    "toggle-zoom-lock",
  ].includes(command.type);
}
export interface ImageViewSnapshot {
  readonly enabled: boolean;
  readonly mode: ViewMode;
  readonly rotation: Rotation;
  readonly zoom: number | null;
  readonly defaultZoom: number | null;
  readonly minZoom: number | null;
  readonly maxZoom: number | null;
  readonly relativeZoom: number;
  readonly offset: { readonly x: number; readonly y: number };
  readonly locked: boolean;
  readonly lockedZoom: number | null;
  readonly feedback:
    | { readonly type: "zoom"; readonly zoom: number }
    | { readonly type: "mode"; readonly mode: ViewMode }
    | { readonly type: "rotation"; readonly rotation: Rotation }
    | { readonly type: "lock"; readonly locked: boolean }
    | null;
}
export interface ImageViewContext {
  readonly canvas: { readonly width: number; readonly height: number } | null;
  readonly media: MediaSnapshot;
}

export interface ImagePose {
  readonly zoom: number;
  readonly rotation: number;
  readonly offset: { readonly x: number; readonly y: number };
}

function imagePanBounds(
  canvas: { readonly width: number; readonly height: number },
  dimensions: { readonly width: number; readonly height: number },
  pose: Pick<ImagePose, "zoom" | "rotation">,
) {
  const sideways = Math.abs(pose.rotation) % 180 === 90;
  const width = (sideways ? dimensions.height : dimensions.width) * pose.zoom;
  const height = (sideways ? dimensions.width : dimensions.height) * pose.zoom;
  return {
    height,
    x: Math.max(0, (width - canvas.width) / 2),
    y: Math.max(0, (height - canvas.height) / 2),
  };
}

export function imageOffset({
  canvas,
  dimensions,
  from,
  to,
  anchor = { x: 0, y: 0 },
  translation = { x: 0, y: 0 },
}: {
  readonly canvas: { readonly width: number; readonly height: number };
  readonly dimensions: { readonly width: number; readonly height: number };
  readonly from: ImagePose;
  readonly to: Pick<ImagePose, "zoom" | "rotation">;
  readonly anchor?: { readonly x: number; readonly y: number };
  readonly translation?: { readonly x: number; readonly y: number };
}) {
  const angle = ((to.rotation - from.rotation) * Math.PI) / 180;
  const cosine = Math.round(Math.cos(angle));
  const sine = Math.round(Math.sin(angle));
  const ratio = to.zoom / from.zoom;
  const x = anchor.x - from.offset.x;
  const y = anchor.y - from.offset.y;
  const limit = imagePanBounds(canvas, dimensions, to);
  return Object.freeze({
    x:
      Math.max(
        -limit.x,
        Math.min(
          limit.x,
          anchor.x + translation.x - (x * cosine - y * sine) * ratio,
        ),
      ) || 0,
    y:
      Math.max(
        -limit.y,
        Math.min(
          limit.y,
          anchor.y + translation.y - (x * sine + y * cosine) * ratio,
        ),
      ) || 0,
  });
}

export function createImageView() {
  let snapshot: ImageViewSnapshot = Object.freeze({
    enabled: false,
    mode: "fit-window",
    rotation: 0,
    zoom: null,
    defaultZoom: null,
    minZoom: null,
    maxZoom: null,
    relativeZoom: 1,
    offset: Object.freeze({ x: 0, y: 0 }),
    locked: false,
    lockedZoom: null,
    feedback: null,
  });
  let retained: ImageViewSnapshot | null = null;
  const clamp = (value: number, lower: number, upper: number) =>
    Math.min(upper, Math.max(lower, value));
  function geometry({ canvas, media }: ImageViewContext) {
    const size = media.dimensions;
    if (
      !media.imageOperationsEnabled ||
      !size ||
      !canvas?.width ||
      !canvas.height
    )
      return null;
    const sideways = Math.abs(snapshot.rotation) === 90;
    const width = sideways ? size.height : size.width;
    const height = sideways ? size.width : size.height;
    const fit = Math.min(canvas.width / width, canvas.height / height);
    const lower = Math.min(fit, 1);
    const upper = Math.max(fit, 4);
    const base = {
      "fit-window": fit,
      "fit-width": canvas.width / width,
      "fit-height": canvas.height / height,
      original: 1,
    }[snapshot.mode];
    return { lower, upper, base: clamp(base, lower, upper) };
  }
  return {
    getSnapshot: () => snapshot,
    gestureEligibility({ canvas, media }: ImageViewContext) {
      let dimensions = media.dimensions;
      let pose: ImagePose | null =
        snapshot.zoom !== null ? { ...snapshot, zoom: snapshot.zoom } : null;
      if (canvas?.width && canvas.height && media.kind === "video") {
        dimensions = media.mainImages.find(
          (item) => item.url === media.url,
        ) ?? {
          width: 3,
          height: 4,
        };
        pose = {
          zoom: Math.min(
            1,
            canvas.width / dimensions.width,
            canvas.height / dimensions.height,
          ),
          rotation: 0,
          offset: { x: 0, y: 0 },
        };
      }
      const bounds =
        canvas && dimensions && pose
          ? imagePanBounds(canvas, dimensions, pose)
          : null;
      const width = canvas?.width ?? 0;
      return {
        width,
        vertical:
          !!canvas?.height && !!bounds && bounds.height <= canvas.height + 1e-6,
        previous:
          width > 0 && (!bounds || bounds.x - (pose?.offset.x ?? 0) <= 10),
        next: width > 0 && (!bounds || bounds.x + (pose?.offset.x ?? 0) <= 10),
      };
    },
    selectionPose(context: ImageViewContext): ImagePose | null {
      const bounds = geometry(context);
      return bounds
        ? {
            zoom: clamp(
              snapshot.lockedZoom ?? bounds.base,
              bounds.lower,
              bounds.upper,
            ),
            rotation: snapshot.rotation,
            offset: { x: 0, y: 0 },
          }
        : null;
    },
    clearFeedback() {
      snapshot = Object.freeze({ ...snapshot, feedback: null });
      return snapshot;
    },
    update(
      context: ImageViewContext,
      reason: "media" | "geometry" | "selection" = "media",
      previous = snapshot,
    ) {
      if (reason === "selection") retained = null;
      else if (previous.enabled) retained = previous;
      const prior = snapshot.enabled ? previous : (retained ?? previous);
      const bounds = geometry(context);
      const initializing =
        (!snapshot.enabled && retained === null) || reason === "selection";
      const requested = initializing
        ? (snapshot.lockedZoom ?? bounds?.base ?? 1)
        : (bounds?.base ?? 1) * prior.relativeZoom;
      const zoom = bounds ? clamp(requested, bounds.lower, bounds.upper) : null;
      snapshot = Object.freeze({
        ...snapshot,
        enabled: bounds !== null,
        zoom,
        relativeZoom: bounds && zoom !== null ? zoom / bounds.base : 1,
        defaultZoom: bounds?.base ?? null,
        minZoom: bounds?.lower ?? null,
        maxZoom: bounds?.upper ?? null,
        offset:
          initializing ||
          zoom === null ||
          !prior.zoom ||
          !context.canvas ||
          !context.media.dimensions
            ? Object.freeze({ x: 0, y: 0 })
            : imageOffset({
                canvas: context.canvas,
                dimensions: context.media.dimensions,
                from: { ...prior, zoom: prior.zoom },
                to: { zoom, rotation: snapshot.rotation },
              }),
        lockedZoom:
          snapshot.locked && reason === "geometry" && zoom !== null
            ? zoom
            : snapshot.lockedZoom,
      });
      return snapshot;
    },
    pinch(
      context: ImageViewContext,
      from: ImagePose,
      requested: number,
      anchor: { readonly x: number; readonly y: number },
      translation: { readonly x: number; readonly y: number },
    ) {
      const bounds = geometry(context);
      if (!bounds || !context.canvas || !context.media.dimensions) return;
      const zoom = clamp(requested, bounds.lower, bounds.upper);
      const offset = imageOffset({
        canvas: context.canvas,
        dimensions: context.media.dimensions,
        from,
        to: { zoom, rotation: snapshot.rotation },
        anchor,
        translation,
      });
      snapshot = Object.freeze({
        ...snapshot,
        zoom,
        relativeZoom: zoom / bounds.base,
        lockedZoom:
          snapshot.locked && zoom !== snapshot.zoom
            ? zoom
            : snapshot.lockedZoom,
        feedback: null,
        offset,
      });
    },
    pan(
      context: ImageViewContext,
      offset: { readonly x: number; readonly y: number },
    ) {
      if (!snapshot.zoom || !context.canvas || !context.media.dimensions)
        return;
      snapshot = Object.freeze({
        ...snapshot,
        offset: imageOffset({
          canvas: context.canvas,
          dimensions: context.media.dimensions,
          from: { ...snapshot, zoom: snapshot.zoom, offset },
          to: { zoom: snapshot.zoom, rotation: snapshot.rotation },
        }),
      });
    },
    dispatch(
      command: ImageViewCommand,
      context: ImageViewContext,
    ): "accepted" | "ignored" | "invalid" {
      const previous = snapshot;
      if (command.type === "toggle-zoom-lock") {
        if (!snapshot.enabled && !snapshot.locked) return "ignored";
        snapshot = Object.freeze({
          ...snapshot,
          locked: !snapshot.locked,
          lockedZoom: snapshot.locked ? null : snapshot.zoom,
          feedback: Object.freeze({ type: "lock", locked: !snapshot.locked }),
        });
        return "accepted";
      }
      if (command.type === "set-rotation") {
        if (![0, -90, 90, 180].includes(command.rotation)) return "invalid";
        if (!snapshot.enabled) return "ignored";
        snapshot = Object.freeze({ ...snapshot, rotation: command.rotation });
        this.update(context, "geometry", previous);
        snapshot = Object.freeze({
          ...snapshot,
          feedback: Object.freeze({
            type: "rotation",
            rotation: command.rotation,
          }),
        });
        return "accepted";
      }
      if (command.type === "set-view-mode") {
        if (
          !["fit-window", "fit-width", "fit-height", "original"].includes(
            command.mode,
          )
        )
          return "invalid";
        if (command.mode === "original" && !snapshot.enabled) return "ignored";
        snapshot = Object.freeze({ ...snapshot, mode: command.mode });
      } else if (!snapshot.enabled) return "ignored";
      const bounds = geometry(context);
      const current = snapshot.zoom;
      if (!bounds || current === null) return "accepted";
      const requested =
        command.type === "zoom-in"
          ? (Math.floor(current * 10 + 1e-9) + 1) / 10
          : command.type === "zoom-out"
            ? (Math.ceil(current * 10 - 1e-9) - 1) / 10
            : command.type === "actual-size"
              ? 1
              : command.type === "double-zoom" &&
                  Math.abs(current / bounds.base - 1) <= 0.001
                ? Math.max(bounds.base * 2, 1)
                : bounds.base;
      const zoom = clamp(requested, bounds.lower, bounds.upper);
      if (
        (command.type === "zoom-in" ||
          command.type === "zoom-out" ||
          (command.type === "double-zoom" &&
            Math.abs(current / bounds.base - 1) <= 0.001)) &&
        zoom === current
      )
        return "ignored";
      snapshot = Object.freeze({
        ...snapshot,
        zoom,
        defaultZoom: bounds.base,
        minZoom: bounds.lower,
        maxZoom: bounds.upper,
        relativeZoom: zoom / bounds.base,
        lockedZoom: snapshot.locked ? zoom : null,
        feedback:
          command.type === "set-view-mode"
            ? Object.freeze({ type: "mode", mode: command.mode })
            : Object.freeze({ type: "zoom", zoom }),
        offset:
          (command.type === "double-zoom" &&
            Math.abs(current / bounds.base - 1) > 0.001) ||
          command.type === "reset-zoom" ||
          command.type === "set-view-mode" ||
          !previous.zoom ||
          !context.canvas ||
          !context.media.dimensions
            ? Object.freeze({ x: 0, y: 0 })
            : imageOffset({
                canvas: context.canvas,
                dimensions: context.media.dimensions,
                from: { ...previous, zoom: previous.zoom },
                to: { zoom, rotation: snapshot.rotation },
                anchor: "anchor" in command ? command.anchor : undefined,
              }),
      });
      return "accepted";
    },
  };
}
