import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createFilmstripUI } from "../src/ui/filmstrip";
import { createViewerController } from "../src/viewer-session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers localized filmstrip selection through the same viewer session", async () => {
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "film-ui",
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
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<Filmstrip session={session} locale="zh-TW" />),
  );
  const second = container.querySelector(
    'button[aria-label="選擇第 2 張圖片"]',
  );
  expect(second).not.toBeNull();
  await act(async () =>
    second?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(session.getSnapshot().position).toBe(2);
  expect(container.querySelectorAll("button")).toHaveLength(2);
  await act(async () => root.unmount());
  session.close("unmount");
});

it("binds non-passive wheel input over thumbnail buttons, consumes modifiers, and removes the binding on unmount", async () => {
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "wheel-ui",
      generation: 1,
      kind: "images",
      totalCount: 10,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 10 }, (_, index) => ({
        id: String(index + 1),
        paths: {},
      })),
    },
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<Filmstrip session={session} locale="en" />),
  );
  const thumbnail = container.querySelector("button");
  if (!thumbnail) throw new Error("Thumbnail did not mount");
  const wheel = (deltaY: number, extra: WheelEventInit = {}) =>
    new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY,
      ...extra,
    });
  const first = wheel(60);
  await act(async () => {
    thumbnail.dispatchEvent(first);
  });
  expect(first.defaultPrevented).toBe(true);
  expect(session.getSnapshot().position).toBe(3);
  await act(async () => {
    thumbnail.dispatchEvent(wheel(20));
  });
  expect(session.getSnapshot().position).toBe(4);
  await act(async () => {
    thumbnail.dispatchEvent(wheel(240, { ctrlKey: true }));
  });
  expect(session.getSnapshot().position).toBe(4);
  const consumed = wheel(240);
  consumed.preventDefault();
  await act(async () => {
    thumbnail.dispatchEvent(consumed);
  });
  expect(session.getSnapshot().position).toBe(4);
  const nav = thumbnail.closest("nav");
  await act(async () => root.unmount());
  const after = wheel(80);
  nav?.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  expect(session.getSnapshot().position).toBe(4);
  session.close("unmount");
});

it("advances exactly one image per captured Chrome mouse notch without accumulating pixel remainder", async () => {
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "physical-mouse",
      generation: 1,
      kind: "images",
      totalCount: 10,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 10 }, (_, index) => ({
        id: String(index + 1),
        paths: {},
      })),
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<Filmstrip session={session} locale="en" />),
  );
  try {
    for (const position of [2, 3, 4, 5]) {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
        deltaMode: 0,
      });
      Object.defineProperties(event, {
        wheelDelta: { value: -120 },
        wheelDeltaX: { value: 0 },
        wheelDeltaY: { value: -120 },
      });
      await act(async () => {
        container.querySelector("button[aria-current]")?.dispatchEvent(event);
      });
      expect(session.getSnapshot().position).toBe(position);
    }
    for (const [deltaX, wheelDeltaX, position] of [
      [389, -389, 9],
      [11, -11, 10],
      [-120, 120, 9],
      [-40, 40, 8],
    ]) {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaX,
      });
      Object.defineProperty(event, "wheelDeltaX", { value: wheelDeltaX });
      await act(async () => {
        container.querySelector("button[aria-current]")?.dispatchEvent(event);
      });
      expect(session.getSnapshot().position).toBe(position);
    }
  } finally {
    await act(async () => root.unmount());
    session.close("unmount");
  }
});
