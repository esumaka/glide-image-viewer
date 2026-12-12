import type { BrowserLease, CloseReason } from "../../viewer/session";

import { createBrowserDownloadBoundary } from "./capabilities";
import { createBrowserVideoBoundary } from "./video";

const historyKey = "__glideImageViewer";

export function createBrowserLease(
  document: Document,
  events: EventTarget,
): BrowserLease {
  const instance = new URL(
    document.querySelector("base")?.getAttribute("href") ?? "/",
    document.location.origin,
  ).href;
  const preferenceKey = `glide-image-viewer:preferences:${instance}`;
  const readViewport = () => ({
    width: document.defaultView?.innerWidth ?? 0,
    height: document.defaultView?.innerHeight ?? 0,
  });
  let viewport: ReturnType<typeof readViewport> | null = null;
  return {
    preferences: {
      read: () =>
        document.defaultView?.localStorage.getItem(preferenceKey) ?? null,
      write(value) {
        document.defaultView?.localStorage.setItem(preferenceKey, value);
      },
    },
    visibility: {
      visible: () => !document.hidden,
      subscribe(listener) {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
    },
    video: createBrowserVideoBoundary(document),
    download: createBrowserDownloadBoundary(document),
    viewport: () => viewport ?? readViewport(),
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
      const resize = () => {
        viewport = readViewport();
      };
      resize();
      const url = new URL(window.location.href);
      const previousState = window.history.state;
      // getRandomValues also works when Stash is served over LAN HTTP.
      const token = Array.from(
        window.crypto.getRandomValues(new Uint8Array(16)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      let ownedState: unknown;
      const isCurrent = () =>
        ownedState !== undefined && window.history.state === ownedState;
      const clearMarker = () => {
        if (!isCurrent()) return;
        const state = { ...window.history.state };
        delete state[historyKey];
        window.history.replaceState(state, "", window.location.href);
      };
      let released = false;
      let finishReclaim: (() => void) | undefined;
      const detachNavigation = () => {
        events.removeEventListener("stash:location", onNavigation);
        window.removeEventListener("pagehide", onNavigation);
      };
      const onNavigation = (event: Event) => {
        if (
          event.type === "stash:location" &&
          event instanceof window.CustomEvent
        ) {
          const location = event.detail?.data?.location;
          // Stash replaces the query string when a mounted source changes its
          // page, display mode, or filters. The source owns collection refresh;
          // its replacement history entry remains owned by the host.
          const currentUrl = new URL(window.location.href);
          if (
            !released &&
            location?.pathname === currentUrl.pathname &&
            currentUrl.pathname === url.pathname &&
            currentUrl.hash === url.hash
          )
            return;
          if (location && window.location.href === url.href) {
            if (isCurrent()) return;
            if (
              finishReclaim &&
              (window.history.state === previousState ||
                (typeof previousState?.key === "string" &&
                  location.key === previousState.key &&
                  window.history.state?.key === previousState.key))
            )
              return;
          }
        }
        session.close("navigation");
        finishReclaim?.();
      };
      const onPopState = () => {
        if (!isCurrent()) session.close("history");
      };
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
          target.closest("video") &&
          [
            " ",
            "Enter",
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
          return;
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
          if (document.fullscreenElement) {
            event.stopImmediatePropagation();
            return;
          }
          event.preventDefault();
          session.close("escape");
        }
        if (event.type === "keydown" && event.key.toLowerCase() === "f") {
          event.preventDefault();
          if (!event.repeat)
            session.dispatch({ type: "toggle-fullscreen", source: "keyboard" });
        }
        if (event.type === "keydown" && event.key.toLowerCase() === "i") {
          event.preventDefault();
          session.dispatch({ type: "toggle-information", source: "keyboard" });
        }
        if (event.type === "keydown" && event.key === " ") {
          event.preventDefault();
          if (!event.repeat)
            session.dispatch({ type: "toggle-slideshow", source: "keyboard" });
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
      const release = (reason: CloseReason = "unmount") => {
        if (released) return;
        released = true;
        window.removeEventListener("resize", resize, true);
        viewport = null;
        for (const name of ["keydown", "keypress", "keyup"] as const)
          document.removeEventListener(name, onKey, true);
        window.removeEventListener("popstate", onPopState, true);
        if (
          body.style.getPropertyValue("overflow") === "hidden" &&
          body.style.getPropertyPriority("overflow") === ""
        ) {
          if (overflow) body.style.setProperty("overflow", overflow, priority);
          else body.style.removeProperty("overflow");
        }
        if (!isCurrent()) {
          detachNavigation();
          return;
        }
        if (
          ["button", "escape", "pull-down", "replaced", "link"].includes(reason)
        ) {
          return new Promise<void>((resolve) => {
            finishReclaim = () => {
              window.removeEventListener("popstate", completed, true);
              detachNavigation();
              finishReclaim = undefined;
              resolve();
            };
            const completed = () => {
              if (!isCurrent()) finishReclaim?.();
            };
            window.addEventListener("popstate", completed, true);
            try {
              window.history.back();
            } catch {
              try {
                clearMarker();
              } finally {
                finishReclaim?.();
              }
            }
          });
        }
        detachNavigation();
        clearMarker();
      };
      try {
        window.addEventListener("resize", resize, true);
        window.history.pushState(
          { ...window.history.state, [historyKey]: token },
          "",
          window.location.href,
        );
        ownedState = window.history.state;
        body.style.setProperty("overflow", "hidden");
        for (const name of ["keydown", "keypress", "keyup"] as const)
          document.addEventListener(name, onKey, true);
        events.addEventListener("stash:location", onNavigation);
        window.addEventListener("pagehide", onNavigation);
        window.addEventListener("popstate", onPopState, true);
      } catch (error) {
        release();
        throw error;
      }
      return release;
    },
  };
}
