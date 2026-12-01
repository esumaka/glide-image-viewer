import type { ViewerSession } from "../viewer-session";

/** Thumbnail buttons belong to this wheel surface, unlike unrelated controls. */
export function bindFilmstripInput(node: HTMLElement, session: ViewerSession) {
  const wheel = (
    event: WheelEvent & {
      readonly wheelDeltaX?: number;
      readonly wheelDeltaY?: number;
    },
  ) => {
    if (event.defaultPrevented) return;
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode as 0 | 1 | 2,
      wheelDeltaX: event.wheelDeltaX,
      wheelDeltaY: event.wheelDeltaY,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
    event.preventDefault();
    event.stopPropagation();
  };
  node.addEventListener("wheel", wheel, { passive: false });
  return () => node.removeEventListener("wheel", wheel);
}
