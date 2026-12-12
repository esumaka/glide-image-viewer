import type { ViewerSession } from "../../viewer/session";

export function bindCanvasInput(node: HTMLElement, session: ViewerSession) {
  const window = node.ownerDocument.defaultView;
  if (!window) return () => {};
  const active = new Set<number>();
  let rect = node.getBoundingClientRect();
  const control = (event: Event) =>
    event.target instanceof window.Element &&
    !!event.target.closest(
      "button, input, textarea, select, a, [contenteditable='true'], [data-glide-pointer-owner], video",
    );
  const point = (event: MouseEvent) => ({
    x: event.clientX - rect.left - rect.width / 2,
    y: event.clientY - rect.top - rect.height / 2,
  });
  const surface = node.closest(".glide-image-viewer") ?? node;
  const consume = (event: Event) => {
    if (control(event)) session.handleInput({ type: "consume" });
  };
  const consumeKey = (event: Event) => {
    if (
      event instanceof window.KeyboardEvent &&
      (event.key === "Enter" || event.key === " ")
    )
      consume(event);
  };
  const down = (event: PointerEvent) => {
    if (control(event)) return;
    rect = node.getBoundingClientRect();
    const result = session.handleInput({
      type: "pointerdown",
      pointerId: event.pointerId,
      pointerType:
        event.pointerType === "touch"
          ? "touch"
          : event.pointerType === "pen"
            ? "pen"
            : "mouse",
      button: event.button,
      ...point(event),
    });
    if (result !== "accepted") return;
    active.delete(event.pointerId);
    active.add(event.pointerId);
    if (active.size > 2) {
      const stale = active.values().next().value;
      if (stale !== undefined) {
        active.delete(stale);
        if (node.hasPointerCapture?.(stale)) node.releasePointerCapture(stale);
      }
    }
    event.preventDefault();
    if (event.isTrusted && typeof node.setPointerCapture === "function") {
      try {
        node.setPointerCapture(event.pointerId);
      } catch {
        /* Window listeners retain the accepted pointer. */
      }
    }
  };
  const update = (event: PointerEvent) => {
    if (!active.has(event.pointerId)) return;
    session.handleInput({
      type: event.type === "pointerup" ? "pointerup" : "pointermove",
      pointerId: event.pointerId,
      pointerType:
        event.pointerType === "touch"
          ? "touch"
          : event.pointerType === "pen"
            ? "pen"
            : "mouse",
      ...point(event),
    });
    event.preventDefault();
    if (event.type === "pointerup") active.delete(event.pointerId);
  };
  const cancel = (event: PointerEvent) => {
    if (!active.has(event.pointerId)) return;
    session.handleInput({
      type:
        event.type === "pointercancel" ? "pointercancel" : "lostpointercapture",
      pointerId: event.pointerId,
    });
    active.clear();
  };
  const wheel = (event: WheelEvent) => {
    if (control(event)) return;
    rect = node.getBoundingClientRect();
    session.handleInput({
      type: "wheel",
      deltaY: event.deltaY,
      ...point(event),
    });
    event.preventDefault();
  };
  surface.addEventListener("pointerdown", consume, true);
  surface.addEventListener("keydown", consumeKey, true);
  node.addEventListener("pointerdown", down);
  node.addEventListener("wheel", wheel, { passive: false });
  window.addEventListener("pointermove", update, { passive: false });
  window.addEventListener("pointerup", update, { passive: false });
  window.addEventListener("pointercancel", cancel);
  node.addEventListener("lostpointercapture", cancel);
  return () => {
    surface.removeEventListener("pointerdown", consume, true);
    surface.removeEventListener("keydown", consumeKey, true);
    node.removeEventListener("pointerdown", down);
    node.removeEventListener("wheel", wheel);
    window.removeEventListener("pointermove", update);
    window.removeEventListener("pointerup", update);
    window.removeEventListener("pointercancel", cancel);
    node.removeEventListener("lostpointercapture", cancel);
    for (const id of active) {
      if (node.hasPointerCapture?.(id)) node.releasePointerCapture(id);
    }
    active.clear();
  };
}
