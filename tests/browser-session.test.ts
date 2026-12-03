import { afterEach, expect, it, vi } from "vitest";
import { createBrowserLease } from "../src/host/browser";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer-session";

const entry: EntrySnapshot = {
  listId: "images-1",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 25 }, image_filter: {} },
  totalCount: 1,
  images: [{ id: "a", paths: {} }],
};

afterEach(() => {
  document.body.replaceChildren();
  document.body.style.overflow = "";
});

it("toggles slideshow with Space while editing controls and buttons retain their own keyboard behavior", () => {
  const session = createViewerController(
    createBrowserLease(document, new EventTarget()),
  ).open(
    {
      ...entry,
      totalCount: 2,
      images: [
        { id: "a", paths: {} },
        { id: "b", paths: {} },
      ],
    },
    "a",
  ).session;
  if (!session) throw new Error("Viewer session did not open");
  const press = (target: Element, repeat = false) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        repeat,
        bubbles: true,
        cancelable: true,
      }),
    );
  press(document.body);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  press(document.body, true);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  const input = document.body.appendChild(document.createElement("input"));
  press(input);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  const viewer = document.body.appendChild(document.createElement("div"));
  viewer.className = "glide-image-viewer";
  press(viewer.appendChild(document.createElement("button")));
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  const menu = viewer.appendChild(document.createElement("div"));
  menu.setAttribute("data-glide-keyboard-owner", "");
  press(menu);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  press(document.body);
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  session.close("unmount");
});

it("repeatedly isolates host shortcuts and restores the exact scroll value without moving focus", async () => {
  const events = new EventTarget();
  const controller = createViewerController(
    createBrowserLease(document, events),
  );
  const input = document.body.appendChild(document.createElement("input"));
  input.focus();
  document.body.style.setProperty("overflow", "clip", "important");
  let hostKeys = 0;
  const onHostKey = () => {
    hostKeys += 1;
  };
  document.addEventListener("keydown", onHostKey);
  try {
    for (let index = 0; index < 20; index += 1) {
      const previousState = history.state;
      controller.open(entry, "a");
      expect(document.activeElement).toBe(input);
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "e", bubbles: true }),
      );
      const session = controller.getSession();
      session?.close("button");
      session?.close("unmount");
      await vi.waitFor(() => expect(history.state).toEqual(previousState));
      expect(document.body.style.getPropertyValue("overflow")).toBe("clip");
      expect(document.body.style.getPropertyPriority("overflow")).toBe(
        "important",
      );
    }
    expect(hostKeys).toBe(0);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "e", bubbles: true }),
    );
    expect(hostKeys).toBe(1);
  } finally {
    document.removeEventListener("keydown", onHostKey);
  }
});

it("honors editing and consumed Esc then closes and restores only its browser state", async () => {
  const events = new EventTarget();
  const controller = createViewerController(
    createBrowserLease(document, events),
  );
  document.body.style.overflow = "clip";
  const previousState = history.state;
  controller.open(entry, "a");
  expect(document.body.style.overflow).toBe("hidden");
  const input = document.body.appendChild(document.createElement("input"));
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(controller.getSession()).not.toBeNull();
  const consumed = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  consumed.preventDefault();
  document.body.dispatchEvent(consumed);
  expect(controller.getSession()).not.toBeNull();
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(controller.getSession()).toBeNull();
  expect(document.body.style.overflow).toBe("clip");
  await vi.waitFor(() => expect(history.state).toEqual(previousState));
  controller.open(entry, "a");
  document.body.style.overflow = "scroll";
  events.dispatchEvent(new Event("stash:location"));
  expect(controller.getSession()).toBeNull();
  expect(document.body.style.overflow).toBe("scroll");
});

it("navigates with unconsumed horizontal arrows while keeping input editing local", () => {
  const controller = createViewerController(
    createBrowserLease(document, new EventTarget()),
  );
  controller.open(
    {
      ...entry,
      totalCount: 2,
      images: [
        { id: "a", paths: {} },
        { id: "b", paths: {} },
      ],
    },
    "a",
  );
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(controller.getSession()?.getSnapshot().image?.id).toBe("b");
  const input = document.body.appendChild(document.createElement("input"));
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
  );
  expect(controller.getSession()?.getSnapshot().image?.id).toBe("b");
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(controller.getSession()?.getSnapshot().image?.id).toBe("a");
  controller.getSession()?.close("button");
});

it("toggles information with I while editing and consumed keys keep priority", () => {
  const controller = createViewerController(
    createBrowserLease(document, new EventTarget()),
  );
  controller.open(entry, "a");
  const session = controller.getSession();
  const opened = session?.getSnapshot().informationOpen;
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "i", bubbles: true, cancelable: true }),
  );
  expect(session?.getSnapshot().informationOpen).toBe(!opened);
  const input = document.body.appendChild(document.createElement("textarea"));
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "I", bubbles: true }),
  );
  expect(session?.getSnapshot().informationOpen).toBe(!opened);
  const consumed = new KeyboardEvent("keydown", {
    key: "i",
    bubbles: true,
    cancelable: true,
  });
  consumed.preventDefault();
  document.body.dispatchEvent(consumed);
  expect(session?.getSnapshot().informationOpen).toBe(!opened);
  session?.close("unmount");
});
