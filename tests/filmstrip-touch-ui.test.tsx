import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createFilmstripUI } from "../src/ui/filmstrip";
import { createViewerController } from "../src/viewer-session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("binds touch over thumbnails, suppresses the trailing click after dragging, and releases listeners on unmount", async () => {
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => 0,
      requestFrame: () => 1,
      cancelFrame() {},
      reducedMotion: () => true,
    },
  }).open(
    {
      listId: "touch-ui",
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
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<Filmstrip session={session} locale="zh-CN" />),
  );
  const nav = container.querySelector("nav");
  const button = container.querySelector('button[aria-current="true"]');
  if (!button || !nav) throw new Error("Filmstrip did not mount");
  const normalOpacity = container.querySelector<HTMLButtonElement>(
    'button:not([aria-current="true"])',
  )?.style.opacity;
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: 30,
    });
    Object.defineProperties(event, {
      pointerType: { value: "touch" },
      pointerId: { value: 1 },
    });
    return event;
  };
  const down = pointer("pointerdown", 200);
  await act(async () => {
    button.dispatchEvent(down);
  });
  expect(down.defaultPrevented).toBe(true);
  await act(async () => {
    window.dispatchEvent(pointer("pointermove", 119));
  });
  expect(session.getSnapshot().position).toBe(5);
  expect(
    container
      .querySelector('button[aria-current="true"]')
      ?.getAttribute("aria-label"),
  ).toBe("选择第 5 张图片");
  const thumbnails = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ];
  expect(thumbnails.length).toBeGreaterThan(1);
  expect(thumbnails.every((item) => item.style.opacity === normalOpacity)).toBe(
    true,
  );
  await act(async () => {
    window.dispatchEvent(pointer("pointerup", 119));
  });
  expect(
    container.querySelector<HTMLButtonElement>('button[aria-current="true"]')
      ?.style.opacity,
  ).toBe("1");
  const click = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    detail: 1,
  });
  await act(async () => {
    button.dispatchEvent(click);
  });
  expect(click.defaultPrevented).toBe(true);
  expect(session.getSnapshot().position).toBe(5);
  await act(async () => root.unmount());
  const after = pointer("pointerdown", 200);
  nav.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  window.dispatchEvent(pointer("pointermove", 0));
  expect(session.getSnapshot().position).toBe(5);
  session.close("unmount");
  container.remove();
});
