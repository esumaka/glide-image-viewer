import type { BrowserLease } from "../viewer-session";

export function createBrowserLease(
  document: Document,
  events: EventTarget,
): BrowserLease {
  return {
    acquire(session) {
      const body = document.body;
      if (
        !body ||
        typeof events?.addEventListener !== "function" ||
        !document.defaultView
      ) {
        throw new Error(
          "The required Stash browser capabilities are unavailable.",
        );
      }
      const overflow = body.style.getPropertyValue("overflow");
      const priority = body.style.getPropertyPriority("overflow");
      const window = document.defaultView;
      let released = false;
      const onNavigation = () => session.close("navigation");
      const onKey = (event: KeyboardEvent) => {
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.key === "Tab"
        )
          return;
        const target = event.target;
        if (
          target instanceof window.Element &&
          target.closest(
            "input, textarea, select, [contenteditable='true'], [role='textbox'], [data-glide-keyboard-owner]",
          )
        )
          return;
        if (
          target instanceof window.Element &&
          target.closest(".glide-image-viewer button") &&
          (event.key === "Enter" || event.key === " ")
        )
          return;
        if (event.type === "keydown" && event.key === "Escape") {
          event.preventDefault();
          session.close("escape");
        }
        if (
          event.type === "keydown" &&
          (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
          event.preventDefault();
          session.dispatch({
            type: event.key === "ArrowLeft" ? "previous" : "next",
            source: "keyboard",
          });
        }
        if (
          event.key.length === 1 ||
          [
            "Escape",
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Home",
            "End",
            "PageUp",
            "PageDown",
          ].includes(event.key)
        )
          event.stopImmediatePropagation();
      };
      const release = () => {
        if (released) return;
        released = true;
        for (const name of ["keydown", "keypress", "keyup"] as const)
          document.removeEventListener(name, onKey, true);
        events.removeEventListener("stash:location", onNavigation);
        window.removeEventListener("pagehide", onNavigation);
        if (
          body.style.getPropertyValue("overflow") === "hidden" &&
          body.style.getPropertyPriority("overflow") === ""
        ) {
          if (overflow) body.style.setProperty("overflow", overflow, priority);
          else body.style.removeProperty("overflow");
        }
      };
      try {
        body.style.setProperty("overflow", "hidden");
        for (const name of ["keydown", "keypress", "keyup"] as const)
          document.addEventListener(name, onKey, true);
        events.addEventListener("stash:location", onNavigation);
        window.addEventListener("pagehide", onNavigation);
      } catch (error) {
        release();
        throw error;
      }
      return release;
    },
  };
}
