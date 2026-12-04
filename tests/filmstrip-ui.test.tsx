import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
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

it("uses compositor-compatible effects for repeated and reversed wheel selection", async () => {
  const originalAnimate = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  let failUpdate = false;
  const animations: {
    frames: Keyframe[];
    cancelled: boolean;
    node: Element | null;
  }[] = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[]) {
      const record: (typeof animations)[number] = {
        frames,
        cancelled: false,
        node: this,
      };
      animations.push(record);
      return {
        effect: {
          get target() {
            return record.node;
          },
          set target(node: Element | null) {
            record.node = node;
          },
          setKeyframes(frames: Keyframe[]) {
            if (failUpdate) {
              failUpdate = false;
              throw new Error("Forced retarget failure");
            }
            record.frames = frames;
          },
          updateTiming() {},
        },
        play() {
          record.cancelled = false;
        },
        currentTime: 65,
        startTime: 0,
        onfinish: null,
        cancel() {
          record.cancelled = true;
        },
      };
    },
  });
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => 65,
      requestFrame: () => 1,
      cancelFrame() {},
      reducedMotion: () => false,
    },
  }).open(
    {
      listId: "compositor-wheel",
      generation: 1,
      kind: "images",
      totalCount: 50,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 50 }, (_, index) => ({
        id: String(index + 1),
        paths: {},
        visual_files: [{ width: 1600, height: 900 }],
      })),
    },
    "20",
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
  try {
    await act(async () =>
      root.render(<Filmstrip session={session} locale="en" />),
    );
    const nav = container.querySelector("nav");
    if (!nav) throw new Error("Filmstrip did not mount");
    let maximumNodes = 0;
    let warmCreated = 0;
    for (let index = 0; index < 80; index++) {
      const deltaY = index % 2 === 0 ? 1 : -1;
      if (index === 20) failUpdate = true;
      await act(async () =>
        nav.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaY,
            deltaMode: 1,
          }),
        ),
      );
      const running = animations.filter((animation) => !animation.cancelled);
      maximumNodes = Math.max(
        maximumNodes,
        container.querySelectorAll("button").length,
      );
      if (index === 20) expect(running).toHaveLength(0);
      else expect(running.length).toBeGreaterThan(0);
      expect(new Set(running.map((item) => item.node)).size).toBe(
        running.length,
      );
      expect(running.length).toBeLessThanOrEqual(maximumNodes + 5);
      expect(animations.length).toBeLessThanOrEqual(maximumNodes + 5);
      if (index === 30) warmCreated = animations.length;
      if (index > 30) expect(animations.length).toBe(warmCreated);
      for (const animation of running)
        for (const frame of animation.frames)
          expect(
            Object.keys(frame).filter(
              (key) => !["transform", "opacity", "offset"].includes(key),
            ),
          ).toEqual([]);
    }
    expect(session.getSnapshot().position).toBe(20);
    await act(async () => {
      session.close("unmount");
      session.close("unmount");
    });
  } finally {
    await act(async () => root.unmount());
    session.close("unmount");
    container.remove();
    if (originalAnimate)
      Object.defineProperty(Element.prototype, "animate", originalAnimate);
    else Reflect.deleteProperty(Element.prototype, "animate");
  }
  expect(animations.filter((animation) => !animation.cancelled)).toEqual([]);
  expect(animations.every((animation) => animation.node === null)).toBe(true);
});

it.each([
  "native",
  "raf",
])("keeps decoded thumbnails visible and centered during repeated %s wheel takeover without metadata dimensions", async (mode) => {
  const originalAnimate = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  let now = 0;
  let nextFrame = 0;
  const frames = new Map<number, () => void>();
  const animations: {
    node: HTMLElement;
    frames: Keyframe[];
    cancelled: boolean;
  }[] = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, keyframes: Keyframe[]) {
      if (mode === "raf") throw new Error("Native animation unavailable");
      let started = now;
      const record = { node: this, frames: keyframes, cancelled: false };
      animations.push(record);
      return {
        effect: {
          set target(node: Element | null) {
            if (node instanceof HTMLElement) record.node = node;
          },
          setKeyframes(frames: Keyframe[]) {
            record.frames = frames;
          },
          updateTiming() {},
        },
        play() {
          record.cancelled = false;
          started = now;
        },
        get currentTime() {
          return now - started;
        },
        startTime: 0,
        onfinish: null,
        cancel() {
          record.cancelled = true;
        },
      };
    },
  });
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => now,
      requestFrame(callback) {
        frames.set(++nextFrame, callback);
        return nextFrame;
      },
      cancelFrame: (id) => frames.delete(id),
      reducedMotion: () => false,
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,decoded",
        width: 1600,
        height: 900,
        release() {},
      }),
    },
  }).open(
    {
      listId: "decoded-wheel",
      generation: 1,
      kind: "images",
      totalCount: 50,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 50 }, (_, index) => ({
        id: String(index + 1),
        paths: {
          thumbnail: `/thumbnail/${index + 1}`,
          image: `/original/${index + 1}`,
        },
        visual_files: [{ width: 0, height: 0 }],
      })),
    },
    "20",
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
  const Filmstrip = createFilmstripUI(React);
  const x = (transform: string) =>
    Number(transform.match(/^translate3d\(([-\d.]+)px/)?.[1]);
  try {
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.dimensions).toEqual({
        width: 1600,
        height: 900,
      }),
    );
    await act(async () =>
      root.render(<Filmstrip session={session} locale="en" />),
    );
    const nav = container.querySelector("nav");
    if (!nav) throw new Error("Filmstrip did not mount");
    for (const deltaY of [1, 1, 1, -1, -1]) {
      await act(async () => {
        now += 65;
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback();
        nav.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaY,
            deltaMode: 1,
          }),
        );
      });
      for (const button of container.querySelectorAll("button")) {
        const window = button.querySelector<HTMLElement>(
          ".glide-filmstrip-window",
        );
        const image = button.querySelector("img");
        if (!window || !image) throw new Error("Thumbnail did not mount");
        const fullWidth = Number.parseFloat(button.style.width);
        const windowX = x(window.style.transform);
        const visibleWidth = fullWidth + windowX;
        expect(windowX).toBeLessThanOrEqual(0);
        expect(visibleWidth).toBeGreaterThanOrEqual(
          session.getSnapshot().filmstrip.height * 0.75 - 0.00001,
        );
        expect(windowX + x(image.style.transform) + fullWidth / 2).toBeCloseTo(
          visibleWidth / 2,
          5,
        );
      }
      for (const animation of animations.filter(
        (animation) =>
          !animation.cancelled &&
          animation.node.matches(".glide-filmstrip-window"),
      ))
        for (const frame of animation.frames)
          expect(x(String(frame.transform))).toBeLessThanOrEqual(0);
    }
    expect(session.getSnapshot().position).toBe(21);
  } finally {
    await act(async () => root.unmount());
    session.close("unmount");
    if (originalAnimate)
      Object.defineProperty(Element.prototype, "animate", originalAnimate);
    else Reflect.deleteProperty(Element.prototype, "animate");
  }
  expect(frames.size).toBe(0);
  expect(animations.filter((animation) => !animation.cancelled)).toEqual([]);
});
