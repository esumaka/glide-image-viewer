import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createBrowserFilmstripDisplay } from "../src/host/browser/filmstrip";
import { createFilmstripUI } from "../src/ui/filmstrip";
import {
  type FilmstripFrame,
  filmstripItems,
} from "../src/viewer/filmstrip/layout";
import { createViewerController } from "../src/viewer/session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("updates selection and late thumbnails without committing the React strip shell", async () => {
  const Filmstrip = createFilmstripUI(React);
  const pending = new Map<string, (response: Response) => void>();
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: (url) => new Promise((resolve) => pending.set(url, resolve)),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 160,
        height: 90,
        release() {},
      }),
    },
  }).open(
    {
      listId: "strip-shell",
      generation: 1,
      kind: "images",
      totalCount: 30,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 30 }, (_, i) => ({
        id: String(i + 1),
        paths: { thumbnail: `/thumb/${i + 1}` },
      })),
    },
    "10",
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
  const commits = vi.fn();
  try {
    await act(async () =>
      root.render(
        <React.Profiler id="filmstrip" onRender={commits}>
          <Filmstrip session={session} locale="en" />
        </React.Profiler>,
      ),
    );
    commits.mockClear();
    expect(
      container
        .querySelector('[data-position="12"] img')
        ?.classList.contains("glide-filmstrip-placeholder"),
    ).toBe(true);
    for (const deltaY of [80, 160, -80])
      await act(async () => {
        session.handleFilmstripInput({
          type: "wheel",
          deltaX: 0,
          deltaY,
          deltaMode: 0,
        });
      });
    await act(async () => {
      pending.get("/thumb/12")?.(new Response(new Uint8Array([1])));
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(
        container
          .querySelector('[data-position="12"] img')
          ?.getAttribute("src"),
      ).toBe("data:image/test,ready"),
    );
    expect(
      container
        .querySelector('[data-position="12"] img')
        ?.classList.contains("glide-filmstrip-placeholder"),
    ).toBe(false);
    expect(
      container
        .querySelector('[aria-current="true"]')
        ?.getAttribute("data-position"),
    ).toBe("12");
    expect(commits).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    session.close("unmount");
  }
});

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

it("accumulates Firefox CSS pixels without treating its derived legacy delta as mouse notches", async () => {
  const userAgent = vi
    .spyOn(window.navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 Gecko/20100101 Firefox/161.0");
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "firefox-wheel",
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
    for (const [deltaY, wheelDeltaY, position] of [
      [80, -240, 2],
      [40, -120, 2],
      [40, -120, 3],
      [-80, 240, 2],
    ]) {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaMode: 0,
        deltaY,
      });
      Object.defineProperty(event, "wheelDeltaY", { value: wheelDeltaY });
      await act(async () => {
        container.querySelector("button[aria-current]")?.dispatchEvent(event);
      });
      expect(session.getSnapshot().position).toBe(position);
    }
  } finally {
    await act(async () => root.unmount());
    session.close("unmount");
    userAgent.mockRestore();
  }
});

it.each([
  800, 2400,
])("groups ordinary wheel movement independently of the %ipx window while preserving local shapes", async (width) => {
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
      totalCount: 200,
      variables: { filter: { page: 1, per_page: 200 }, image_filter: {} },
      images: Array.from({ length: 200 }, (_, index) => ({
        id: String(index + 1),
        paths: {},
        visual_files: [{ width: 1600, height: 900 }],
      })),
    },
    "80",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width,
    height: 600,
    source: "layout",
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <React.StrictMode>
          <Filmstrip session={session} locale="en" />
        </React.StrictMode>,
      ),
    );
    const nav = container.querySelector("nav");
    if (!nav) throw new Error("Filmstrip did not mount");
    let maximumNodes = 0;
    let warmCreated = 0;
    for (let index = 0; index < 80; index++) {
      const deltaY = index < 40 ? 1 : -1;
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
      const tabOrder = [...container.querySelectorAll("button")].map((node) =>
        Number(node.dataset.position),
      );
      expect(tabOrder).toEqual([...tabOrder].sort((a, b) => a - b));
      maximumNodes = Math.max(
        maximumNodes,
        container.querySelectorAll("button").length,
      );
      if (index === 20) expect(running).toHaveLength(0);
      else expect(running.length).toBeGreaterThan(0);
      expect(new Set(running.map((item) => item.node)).size).toBe(
        running.length,
      );
      const local = running.filter((item) =>
        item.node?.matches(".glide-filmstrip-item"),
      );
      expect(local.length).toBeLessThanOrEqual(2);
      // One common track, up to three block groups, and a tail plus three effects per shape.
      expect(running.length).toBeLessThanOrEqual(1 + 3 + 2 * 4);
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
    expect(session.getSnapshot().position).toBe(80);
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
    Number(transform.match(/^translate(?:3d)?\(([-\d.]+)px/)?.[1] ?? 0);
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

it("keeps shared thumbnail movement in spacing bands through animation handoff", () => {
  const originalAnimate = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  const animations: { node: Element; frames: Keyframe[] }[] = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[]) {
      const record = { node: this, frames };
      animations.push(record);
      return {
        effect: {
          target: this,
          setKeyframes(next: Keyframe[]) {
            record.frames = next;
          },
          updateTiming() {},
        },
        play() {},
        currentTime: 0,
        startTime: 0,
        onfinish: null,
        cancel() {},
      };
    },
  });
  const track = document.createElement("div");
  Object.defineProperty(track.ownerDocument.defaultView, "CSS", {
    configurable: true,
    value: { supports: () => true },
  });
  const browser = createBrowserFilmstripDisplay();
  const layout = {
    center: 22.25,
    height: 44.5 / 0.75,
    gap: 5.5,
    lift: 8,
    items: Array.from({ length: 12 }, (_, i) => ({
      position: i + 1,
      imageId: String(i + 1),
      title: null,
      fullWidth: 80,
    })),
  };
  const from: FilmstripFrame = { layout, pose: { position: 1, shapes: [] } };
  const to: FilmstripFrame = { layout, pose: { position: 0, shapes: [] } };
  try {
    browser.track(track);
    browser.display.render(from);
    browser.update(
      layout.items.map((item) => ({
        position: item.position,
        label: String(item.position),
        title: "",
        selected: false,
        url: "",
      })),
      () => {},
    );
    browser.display.render(from);
    const animation = browser.display.animate?.(
      {
        layout,
        frames: [
          { offset: 0, pose: from.pose },
          { offset: 1, pose: to.pose },
        ],
        duration: 350,
        easing: "linear(0, 1)",
      },
      () => {},
    );
    if (!animation) throw new Error("Shared filmstrip animation is missing");
    const trackEffect = animations.find((entry) => entry.node === track);
    expect(trackEffect?.frames).toEqual([
      { transform: "translate3d(-50.000000px, 0.000000px, 0)", offset: 0 },
      { transform: "translate3d(0.000000px, 0.000000px, 0)", offset: 1 },
    ]);
    expect(animations).toHaveLength(1);

    animation.cancel();
    browser.display.render(to);
    const globalX = (position: number) => {
      const button = track.querySelector<HTMLElement>(
        `[data-position="${position}"]`,
      );
      if (!button) throw new Error(`Thumbnail ${position} is missing`);

      const value = (transform: string) =>
        Number(transform.match(/^translate(?:3d)?\(([-\d.]+)px/)?.[1] ?? 0);
      let result = 0;
      for (
        let node: HTMLElement | null = button;
        node;
        node = node.parentElement
      ) {
        result += value(node.style.transform);
        if (node === track) break;
      }
      return result;
    };
    for (const item of filmstripItems(to))
      expect(globalX(item.position)).toBeCloseTo(item.x, 5);
    const parents = new Map(
      [...track.querySelectorAll("button")].map((node) => [
        node,
        node.parentElement,
      ]),
    );
    const expanded = {
      position: 0,
      shapes: [{ position: 5, expansion: 35.5, weight: 1 }],
    };
    const next = browser.display.animate?.(
      {
        layout,
        frames: [
          { offset: 0, pose: to.pose },
          { offset: 1, pose: expanded },
        ],
        duration: 350,
        easing: "linear",
      },
      () => {},
    );
    for (const [node, parent] of parents)
      expect(node.parentElement).toBe(parent);
    next?.cancel();
  } finally {
    browser.track(null);
    if (originalAnimate)
      Object.defineProperty(Element.prototype, "animate", originalAnimate);
    else Reflect.deleteProperty(Element.prototype, "animate");
  }
});

it("continues a failed late trajectory and restores host-owned DOM after ref reattachment", () => {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  const animations: { target: Element | null; cancelled: boolean }[] = [];
  let failLate = false;
  let now = 60;
  let nextFrame = 0;
  const frames = new Map<number, () => void>();
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement) {
      if (failLate && this.dataset.position === "16") {
        failLate = false;
        throw new Error("Late shape is unavailable");
      }
      const effect: {
        target: Element | null;
        setKeyframes(): void;
        updateTiming(): void;
      } = { target: this, setKeyframes() {}, updateTiming() {} };
      const state = {
        get target() {
          return effect.target;
        },
        cancelled: false,
      };
      animations.push(state);
      return {
        effect,
        currentTime: 60,
        startTime: 0,
        onfinish: null,
        play() {
          state.cancelled = false;
        },
        cancel() {
          state.cancelled = true;
        },
      };
    },
  });
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1370, height: 637 }),
    motion: {
      now: () => now,
      requestFrame(callback) {
        frames.set(++nextFrame, callback);
        return nextFrame;
      },
      cancelFrame(id) {
        frames.delete(id);
      },
      reducedMotion: () => false,
    },
  }).open(
    {
      listId: "late-track",
      generation: 1,
      kind: "images",
      totalCount: 30,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 30 }, (_, i) => ({
        id: String(i + 1),
        paths: {},
        visual_files: [{ width: 1600, height: 900 }],
      })),
    },
    "15",
  ).session;
  if (!session) throw new Error("Session did not open");
  const browser = createBrowserFilmstripDisplay();
  const track = document.createElement("div");
  const select = (position: number) => {
    session.dispatch({
      type: "select-filmstrip",
      position,
      source: "filmstrip",
    });
  };
  const update = (omit?: number) =>
    browser.update(
      session
        .getSnapshot()
        .filmstrip.items.filter((i) => i.position !== omit)
        .map((i) => ({
          position: i.position,
          label: String(i.position),
          title: "",
          selected: i.position === session.getSnapshot().position,
          url: "",
        })),
      select,
    );
  try {
    session.dispatch({
      type: "measure-canvas",
      width: 1040,
      height: 637,
      source: "layout",
    });
    browser.track(track);
    session.attachFilmstripDisplay(browser.display);
    update(16);
    select(16);
    expect(animations.some((a) => !a.cancelled)).toBe(true);
    failLate = true;
    expect(() => update()).not.toThrow();
    expect(failLate).toBe(false);
    expect(animations.every((a) => a.cancelled && a.target === null)).toBe(
      true,
    );
    expect(frames.size).toBeGreaterThan(0);
    const button = track.querySelector<HTMLButtonElement>(
      '[data-position="16"]',
    );
    const before = button?.style.transform;
    now += 80;
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback();
    expect(button?.style.transform).not.toBe(before);
    select(17);
    update();
    expect(animations.some((a) => !a.cancelled)).toBe(true);
    browser.track(null);
    browser.track(null);
    expect(track.childElementCount).toBe(0);
    expect(animations.every((a) => a.cancelled && a.target === null)).toBe(
      true,
    );
    browser.track(track);
    expect(track.querySelectorAll("button")).toHaveLength(
      session.getSnapshot().filmstrip.items.length,
    );
    expect(
      new Set(
        [...track.querySelectorAll("button")].map((n) => n.dataset.position),
      ).size,
    ).toBe(track.querySelectorAll("button").length);
    track.querySelector<HTMLButtonElement>('[data-position="18"]')?.click();
    expect(session.getSnapshot().position).toBe(18);
  } finally {
    session.close("unmount");
    browser.track(null);
    if (original) Object.defineProperty(Element.prototype, "animate", original);
    else Reflect.deleteProperty(Element.prototype, "animate");
  }
  expect(animations.every((a) => a.cancelled && a.target === null)).toBe(true);
});
