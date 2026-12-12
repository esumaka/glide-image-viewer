import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createBrowserLease } from "../src/host/browser/browser";
import { createImageControls } from "../src/ui/image-controls";
import { createViewerController } from "../src/viewer/session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("navigates menu levels with arrow keys while preserving the browsing position and local editing", async () => {
  const opened = createViewerController(
    createBrowserLease(document, new EventTarget()),
  ).open(
    {
      listId: "controls-integration",
      generation: 1,
      kind: "images",
      totalCount: 2,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        { id: "a", paths: {} },
        { id: "b", paths: {} },
      ],
    },
    "a",
  ).session;
  if (!opened) throw new Error("Viewer session did not open");
  const session = opened;
  const Controls = createImageControls({ React });
  function App() {
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      session.getSnapshot,
    );
    return <Controls session={session} snapshot={snapshot} locale="en" />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  container.className = "glide-image-viewer";
  const root = createRoot(container);
  const button = (label: string) => {
    const selector = `button[aria-label="${label}"]`;
    const element =
      container.querySelector<HTMLButtonElement>(
        `.glide-menu-panel ${selector}`,
      ) ?? container.querySelector<HTMLButtonElement>(selector);
    if (!element) throw new Error(`Missing control: ${label}`);
    return element;
  };
  const key = async (target: Element | null, value: string) => {
    if (!target) throw new Error("Keyboard target is missing");
    await act(async () =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: value,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  };
  try {
    await act(async () => root.render(<App />));
    button("More options").focus();
    await act(async () => button("More options").click());
    expect(document.activeElement).toBe(button("More options"));
    button("Slideshow settings").focus();
    await key(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(button("View mode"));
    await key(document.activeElement, "ArrowRight");
    expect(document.activeElement).toBe(button("Fit to window"));
    await key(document.activeElement, "End");
    expect(document.activeElement).toBe(button("Fit to height"));
    await key(document.activeElement, "ArrowLeft");
    expect(document.activeElement).toBe(button("View mode"));
    expect(button("View mode").getAttribute("aria-expanded")).toBe("false");
    await key(document.activeElement, "Home");
    expect(document.activeElement).toBe(button("Slideshow settings"));
    await key(document.activeElement, "ArrowRight");
    await act(async () => button("Slide interval (1–60s)").click());
    const input = container.querySelector<HTMLInputElement>("input");
    expect(document.activeElement).toBe(input);
    await key(input, "ArrowRight");
    expect(document.activeElement).toBe(input);
    await key(input, "Escape");
    expect(container.querySelector(".glide-menu-panel")).not.toBeNull();
    button("Loop playback").focus();
    await key(document.activeElement, "Escape");
    expect(document.activeElement).toBe(button("Slideshow settings"));
    expect(container.querySelector(".glide-submenu")).toBeNull();
    await key(document.activeElement, "Escape");
    expect(container.querySelector(".glide-menu-panel")).toBeNull();
    expect(session.getSnapshot().position).toBe(1);
    expect(session.getSnapshot().slideshow.playing).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    session.close("unmount");
  }
});
