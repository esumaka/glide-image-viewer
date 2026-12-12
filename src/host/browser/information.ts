import type { ProgressDisplayTarget } from "../../viewer/interaction/progress";
import type { ViewerSession } from "../../viewer/session";

export function createBrowserInformationDisplay(
  node: HTMLElement,
): ProgressDisplayTarget {
  const transform = (position: number) =>
    `translate3d(0, ${(1 - position) * 100}%, 0)`;
  return {
    render(position) {
      node.style.transform =
        node.ownerDocument.defaultView &&
        node.ownerDocument.defaultView.innerWidth < 1024
          ? transform(position)
          : "";
    },
    animate(spring, finish) {
      const window = node.ownerDocument.defaultView;
      if (
        !window ||
        window.innerWidth >= 1024 ||
        !window.CSS?.supports("animation-timing-function", spring.easing)
      )
        throw new Error("Information animations are unavailable.");
      const effect = node.animate(
        [
          { transform: transform(spring.low) },
          { transform: transform(spring.high) },
        ],
        { duration: spring.duration, easing: spring.easing, fill: "both" },
      );
      effect.startTime = node.ownerDocument.timeline.currentTime;
      effect.onfinish = finish;
      return {
        currentTime: () =>
          typeof effect.currentTime === "number" ? effect.currentTime : 0,
        cancel() {
          effect.onfinish = null;
          effect.cancel();
        },
      };
    },
  };
}

export function bindInformationHandle(
  node: HTMLElement,
  session: ViewerSession,
) {
  const window = node.ownerDocument.defaultView;
  if (!window) return () => {};
  let active: number | null = null;
  const send = (
    event: PointerEvent,
    type: "pointerdown" | "pointermove" | "pointerup",
  ) =>
    session.handleInformationInput({
      type,
      pointerId: event.pointerId,
      pointerType:
        event.pointerType === "touch"
          ? "touch"
          : event.pointerType === "pen"
            ? "pen"
            : "mouse",
      button: event.button,
      x: event.clientX,
      y: event.clientY,
    });
  const down = (event: PointerEvent) => {
    if (!session.getSnapshot().information.dragging) active = null;
    if (active !== null || send(event, "pointerdown") !== "accepted") return;
    active = event.pointerId;
    event.preventDefault();
    if (event.isTrusted && node.setPointerCapture) {
      try {
        node.setPointerCapture(active);
      } catch {
        /* Window listeners retain the accepted pointer. */
      }
    }
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== active) return;
    send(event, event.type === "pointerup" ? "pointerup" : "pointermove");
    event.preventDefault();
    if (event.type === "pointerup") active = null;
  };
  const cancel = (event: PointerEvent) => {
    if (event.pointerId !== active) return;
    session.handleInformationInput({
      type:
        event.type === "pointercancel" ? "pointercancel" : "lostpointercapture",
      pointerId: event.pointerId,
    });
    active = null;
  };
  node.addEventListener("pointerdown", down);
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", move, { passive: false });
  window.addEventListener("pointercancel", cancel);
  node.addEventListener("lostpointercapture", cancel);
  return () => {
    node.removeEventListener("pointerdown", down);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", move);
    window.removeEventListener("pointercancel", cancel);
    node.removeEventListener("lostpointercapture", cancel);
    if (active !== null && node.hasPointerCapture?.(active))
      node.releasePointerCapture(active);
    active = null;
  };
}
