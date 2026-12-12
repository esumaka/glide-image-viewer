import type { ViewerSession } from "../../viewer/session";

/** Thumbnail buttons belong to this wheel surface, unlike unrelated controls. */
export function bindFilmstripInput(node: HTMLElement, session: ViewerSession) {
  const window = node.ownerDocument.defaultView;
  // Gecko derives legacy wheel deltas from pixels; they do not identify notches.
  const useLegacyWheelDelta = !/Firefox\//.test(
    window?.navigator.userAgent ?? "",
  );
  let active: { id: number; x: number; y: number } | null = null;
  let suppressClick = false;
  const down = (event: PointerEvent) => {
    if (event.defaultPrevented || event.pointerType !== "touch") return;
    const result = session.handleFilmstripInput({
      type: "pointerdown",
      pointerId: event.pointerId,
      pointerType: "touch",
      x: event.clientX,
      y: event.clientY,
    });
    if (result !== "accepted") return;
    suppressClick = false;
    active = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.preventDefault();
    event.stopPropagation();
    if (event.isTrusted && node.setPointerCapture) {
      try {
        node.setPointerCapture(event.pointerId);
      } catch {
        /* Window listeners retain the accepted pointer. */
      }
    }
  };
  const update = (event: PointerEvent) => {
    if (!active || active.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - active.x, event.clientY - active.y) >= 8)
      suppressClick = true;
    session.handleFilmstripInput({
      type: event.type === "pointerup" ? "pointerup" : "pointermove",
      pointerId: event.pointerId,
      pointerType: "touch",
      x: event.clientX,
      y: event.clientY,
    });
    if (event.type === "pointerup") active = null;
    event.preventDefault();
    event.stopPropagation();
  };
  const cancel = (event: PointerEvent) => {
    if (!active || active.id !== event.pointerId) return;
    active = null;
    suppressClick = true;
    session.handleFilmstripInput({
      type:
        event.type === "pointercancel" ? "pointercancel" : "lostpointercapture",
      pointerId: event.pointerId,
    });
  };
  const click = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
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
      wheelDeltaX: useLegacyWheelDelta ? event.wheelDeltaX : undefined,
      wheelDeltaY: useLegacyWheelDelta ? event.wheelDeltaY : undefined,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
    event.preventDefault();
    event.stopPropagation();
  };
  node.addEventListener("wheel", wheel, { passive: false });
  node.addEventListener("pointerdown", down);
  node.addEventListener("lostpointercapture", cancel);
  node.addEventListener("click", click, true);
  window?.addEventListener("pointermove", update, { passive: false });
  window?.addEventListener("pointerup", update, { passive: false });
  window?.addEventListener("pointercancel", cancel);
  return () => {
    node.removeEventListener("wheel", wheel);
    node.removeEventListener("pointerdown", down);
    node.removeEventListener("lostpointercapture", cancel);
    node.removeEventListener("click", click, true);
    window?.removeEventListener("pointermove", update);
    window?.removeEventListener("pointerup", update);
    window?.removeEventListener("pointercancel", cancel);
    if (active) {
      const id = active.id;
      active = null;
      session.handleFilmstripInput({ type: "interrupt" });
      if (node.hasPointerCapture?.(id)) node.releasePointerCapture(id);
    }
  };
}
