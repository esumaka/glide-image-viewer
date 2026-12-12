import type { ViewerSession, ViewerSnapshot } from "../viewer/session";

function sameFields(a: object, b: object, ignored: readonly string[] = []) {
  return Object.keys(a).every(
    (key) =>
      ignored.includes(key) || Reflect.get(a, key) === Reflect.get(b, key),
  );
}

/** Cache only the presentation consumed by each subscriber; diagnostics stay live. */
export function createPresentationSnapshot(
  session: ViewerSession,
  surface: "viewer" | "filmstrip",
) {
  let previous: ViewerSnapshot | undefined;
  return () => {
    const next = session.getSnapshot();
    if (previous) {
      const same =
        surface === "filmstrip"
          ? previous.status === next.status &&
            previous.position === next.position &&
            previous.filmstrip === next.filmstrip &&
            previous.media.thumbnails === next.media.thumbnails
          : sameFields(previous, next, ["media", "resources", "filmstrip"]) &&
            sameFields(previous.filmstrip, next.filmstrip, ["items"]) &&
            sameFields(previous.media, next.media, [
              "resources",
              "thumbnails",
              "mainImages",
              "dimensions",
              "thumbnail",
              "original",
            ]) &&
            previous.media.dimensions?.width === next.media.dimensions?.width &&
            previous.media.dimensions?.height ===
              next.media.dimensions?.height &&
            sameFields(previous.media.thumbnail, next.media.thumbnail) &&
            sameFields(previous.media.original, next.media.original);
      if (same) return previous;
    }
    previous = next;
    return next;
  };
}
