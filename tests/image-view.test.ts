import { expect, it, vi } from "vitest";
import {
  createBrowserImageDisplayTarget,
  createBrowserImageMotionBoundary,
} from "../src/host/browser/image-motion";
import type {
  ImageMotionBoundary,
  ImagePresentation,
} from "../src/viewer/image/motion";
import { imageOffset } from "../src/viewer/image/view";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

it("does not rewrite image styles when the displayed pose is unchanged", () => {
  const node = document.createElement("img");
  const target = createBrowserImageDisplayTarget(node);
  let writes = 0;
  Object.defineProperty(node, "style", {
    configurable: true,
    value: new Proxy(
      { removeProperty: vi.fn() },
      {
        set(target, property, value) {
          writes++;
          return Reflect.set(target, property, value);
        },
      },
    ),
  });
  const pose: ImagePresentation = {
    width: 640,
    height: 480,
    zoom: 1,
    rotation: 0,
    offset: { x: 0, y: 0 },
  };
  target.render(pose);
  const firstWrites = writes;
  expect(firstWrites).toBeGreaterThan(0);
  createBrowserImageDisplayTarget(node).render({
    ...pose,
    offset: { ...pose.offset },
  });

  expect(writes).toBe(firstWrites);
});

const image = (id: string, width: number, height: number): ViewerImage => ({
  id,
  paths: { thumbnail: `/thumbnail/${id}`, image: `/original/${id}` },
  visual_files: [{ __typename: "ImageFile", id: `file-${id}`, width, height }],
});

async function open(
  images = [image("a", 640, 480)],
  width = 320,
  height = 240,
  motion?: ImageMotionBoundary,
) {
  const entry: EntrySnapshot = {
    listId: "image-view",
    generation: 1,
    kind: "images",
    variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
    totalCount: images.length,
    images,
  };
  const controller = createViewerController({
    acquire: () => () => {},
    motion,
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 120,
        height: 80,
        release() {},
      }),
    },
  });
  const session = controller.open(entry, images[0]?.id ?? "").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({ type: "measure-canvas", source: "layout", width, height });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.status).toBe("ready"),
  );
  return session;
}

it("uses original dimensions for the default and lower zoom instead of decoded thumbnail dimensions", async () => {
  const session = await open();
  expect(session.getSnapshot()).toMatchObject({
    view: {
      enabled: true,
      mode: "fit-window",
      rotation: 0,
      zoom: 0.5,
      defaultZoom: 0.5,
      minZoom: 0.5,
      maxZoom: 4,
      relativeZoom: 1,
      offset: { x: 0, y: 0 },
    },
  });
  session.close("unmount");
});

it("restores the same image pose after originals are temporarily hidden and initializes the next selection independently", async () => {
  const images = ["a", "b"].map((id) => ({
    ...image(id, 800, 600),
    paths: { image: `/original/${id}` },
  }));
  const session = await open(images, 400, 800);
  try {
    session.dispatch({
      type: "actual-size",
      source: "menu",
      anchor: { x: 100, y: 0 },
    });
    session.dispatch({
      type: "set-originals-paused",
      source: "filmstrip",
      paused: true,
    });
    expect(session.getSnapshot()).toMatchObject({
      media: { display: "placeholder" },
      view: { enabled: false, zoom: null },
    });
    session.dispatch({
      type: "set-originals-paused",
      source: "filmstrip",
      paused: false,
    });
    expect(session.getSnapshot().view).toMatchObject({
      zoom: 1,
      offset: { x: -100, y: 0 },
    });
    session.dispatch({
      type: "set-originals-paused",
      source: "filmstrip",
      paused: true,
    });
    session.dispatch({ type: "next", source: "button" });
    session.dispatch({
      type: "set-originals-paused",
      source: "filmstrip",
      paused: false,
    });
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.display).toBe("original"),
    );
    expect(session.getSnapshot().view).toMatchObject({
      zoom: 0.5,
      offset: { x: 0, y: 0 },
    });
  } finally {
    session.close("unmount");
  }
});

it("steps from the committed target, clamps every mode, and keeps explicit 100% separate from the view mode", async () => {
  const session = await open();
  expect(session.dispatch({ type: "zoom-out", source: "button" })).toBe(
    "ignored",
  );
  session.dispatch({ type: "zoom-in", source: "button" });
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 0.7, relativeZoom: 1.4 },
  });
  session.dispatch({
    type: "set-view-mode",
    mode: "fit-height",
    source: "menu",
  });
  session.dispatch({ type: "actual-size", source: "menu" });
  expect(session.getSnapshot()).toMatchObject({
    view: { mode: "fit-height", zoom: 1 },
  });
  session.dispatch({ type: "reset-zoom", source: "button" });
  expect(session.getSnapshot()).toMatchObject({
    view: { mode: "fit-height", zoom: 0.5, offset: { x: 0, y: 0 } },
  });
  session.close("unmount");
});

it("keeps absolute orientation and recalculates relative zoom from the clamped result on canvas round trips", async () => {
  const session = await open([image("a", 800, 600)], 800, 600);
  for (let i = 0; i < 30; i++)
    session.dispatch({ type: "zoom-in", source: "button" });
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 1600,
    height: 1200,
  });
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 4, defaultZoom: 2, relativeZoom: 2 },
  });
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 800,
    height: 600,
  });
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 2, relativeZoom: 2 },
  });
  session.dispatch({ type: "set-rotation", rotation: 90, source: "button" });
  expect(session.getSnapshot()).toMatchObject({
    view: { rotation: 90, defaultZoom: 0.75, zoom: 1.5, relativeZoom: 2 },
  });
  session.dispatch({ type: "set-rotation", rotation: 90, source: "menu" });
  expect(session.getSnapshot()).toMatchObject({
    view: { rotation: 90, zoom: 1.5 },
  });
  session.dispatch({ type: "next", source: "button" });
  session.close("unmount");
});

it("preserves a 20% locked target across a constrained small image until an explicit action updates it", async () => {
  const session = await open([
    image("a", 1600, 1200),
    image("b", 100, 100),
    image("c", 1600, 1200),
  ]);
  session.dispatch({ type: "toggle-zoom-lock", source: "button" });
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 0.2, locked: true, lockedZoom: 0.2 },
  });
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 1, lockedZoom: 0.2 },
  });
  expect(session.dispatch({ type: "zoom-out", source: "menu" })).toBe(
    "ignored",
  );
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 0.2, lockedZoom: 0.2 },
  });
  session.dispatch({ type: "previous", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  session.dispatch({ type: "actual-size", source: "menu" });
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 1, lockedZoom: 1 },
  });
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  expect(session.getSnapshot()).toMatchObject({
    view: { zoom: 1, lockedZoom: 1 },
  });
  session.close("unmount");
});

it("prioritizes image boundaries over the requested anchor and rotates the original center content", () => {
  const dimensions = { width: 1000, height: 4000 };
  expect(
    imageOffset({
      canvas: { width: 1000, height: 800 },
      dimensions,
      from: { zoom: 1, rotation: 0, offset: { x: 0, y: 1600 } },
      to: { zoom: 0.5, rotation: 0 },
      anchor: { x: 500, y: 400 },
    }),
  ).toEqual({ x: 0, y: 600 });
  expect(
    imageOffset({
      canvas: { width: 800, height: 600 },
      dimensions: { width: 1600, height: 800 },
      from: { zoom: 1, rotation: 0, offset: { x: 200, y: 50 } },
      to: { zoom: 1, rotation: 90 },
    }),
  ).toEqual({ x: 0, y: 200 });
});

it("commits zoom immediately while the image alone continues its 180ms cubic ease-out presentation", async () => {
  let time = 0;
  let next = 0;
  const frames = new Map<number, () => void>();
  const motion: ImageMotionBoundary = {
    now: () => time,
    requestFrame(callback) {
      frames.set(++next, callback);
      return next;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
    reducedMotion: () => false,
  };
  const frame = (now: number) => {
    time = now;
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback();
  };
  const session = await open(undefined, undefined, undefined, motion);
  const rendered: Array<ImagePresentation | null> = [];
  const detach = session.attachImageDisplay({
    render: (pose) => rendered.push(pose),
  });
  let notifications = 0;
  session.subscribe(() => notifications++);
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot().view.zoom).toBe(0.6);
  expect(rendered.at(-1)?.zoom).toBe(0.5);
  const committedNotifications = notifications;
  frame(90);
  expect(rendered.at(-1)?.zoom).toBeCloseTo(0.5875);
  expect(notifications).toBe(committedNotifications);
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot().view.zoom).toBe(0.7);
  expect(rendered.at(-1)?.zoom).toBeCloseTo(0.5875);
  frame(180);
  expect(rendered.at(-1)?.zoom).toBeCloseTo(0.6859375);
  session.dispatch({ type: "set-rotation", rotation: 90, source: "button" });
  expect(rendered.at(-1)).toMatchObject({ zoom: 0.7, rotation: 0 });
  frame(360);
  expect(rendered.at(-1)?.zoom).toBeCloseTo(0.525);
  expect(rendered.at(-1)?.rotation).toBe(90);
  session.dispatch({ type: "zoom-in", source: "button" });
  session.close("unmount");
  expect(frames.size).toBe(0);
  const closedRenders = rendered.length;
  frame(900);
  expect(rendered).toHaveLength(closedRenders);
  detach();
});

it("continues native presentation from its displayed time and settles immediately when reduced motion changes", async () => {
  const interruptions = new Set<() => void>();
  let reduced = false;
  const cancelled: number[] = [];
  const animations: Array<{
    from: ImagePresentation;
    to: ImagePresentation;
    time: number;
    finish(): void;
  }> = [];
  const session = await open(undefined, undefined, undefined, {
    now: () => 0,
    requestFrame: () => {
      throw new Error("Native animation should own playback");
    },
    cancelFrame() {},
    reducedMotion: () => reduced,
    subscribeInterruption(listener) {
      interruptions.add(listener);
      return () => {
        interruptions.delete(listener);
      };
    },
  });
  const rendered: Array<ImagePresentation | null> = [];
  session.attachImageDisplay({
    render: (pose) => rendered.push(pose),
    animate(from, to, finish) {
      const index = animations.length;
      const animation = { from, to, time: 0, finish };
      animations.push(animation);
      return {
        currentTime: () => animation.time,
        cancel: () => {
          cancelled.push(index);
        },
      };
    },
  });
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(animations).toHaveLength(1);
  const first = animations[0];
  if (!first) throw new Error("Animation did not start");
  first.time = 90;
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(animations[1]?.from.zoom).toBeCloseTo(0.5875);
  expect(cancelled).toEqual([0]);
  first.finish();
  expect(rendered.at(-1)?.zoom).toBeCloseTo(0.5875);
  reduced = true;
  for (const interrupt of interruptions) interrupt();
  expect(rendered.at(-1)?.zoom).toBe(0.7);
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(rendered.at(-1)?.zoom).toBe(0.8);
  expect(animations).toHaveLength(2);
  session.close("unmount");
  expect(cancelled).toEqual([0, 1]);
});

it("plays each double zoom for its full duration when the document timeline resumes after idle", async () => {
  const session = await open(
    undefined,
    undefined,
    undefined,
    createBrowserImageMotionBoundary(document),
  );
  const node = document.createElement("img");
  const previousTimeline = Object.getOwnPropertyDescriptor(
    document,
    "timeline",
  );
  const timeline = { currentTime: 100 };
  const effects: Array<{
    startTime: number | null;
    readonly currentTime: number;
    onfinish: (() => void) | null;
    cancel(): void;
  }> = [];
  Object.defineProperty(document, "timeline", {
    configurable: true,
    value: timeline,
  });
  Object.defineProperty(node, "animate", {
    value() {
      const animation: {
        startTime: number | null;
        readonly currentTime: number;
        onfinish: (() => void) | null;
        cancel: ReturnType<typeof vi.fn>;
      } = {
        startTime: null,
        get currentTime() {
          return this.startTime === null
            ? 0
            : timeline.currentTime - this.startTime;
        },
        onfinish: null,
        cancel: vi.fn(),
      };
      effects.push(animation);
      return animation;
    },
  });
  try {
    session.attachImageDisplay(createBrowserImageDisplayTarget(node));
    for (const idle of [0, 100, 800]) {
      session.dispatch({
        type: "double-zoom",
        source: "pointer",
        anchor: { x: 0, y: 0 },
      });
      const animation = effects.at(-1);
      if (!animation) throw new Error("Double zoom did not start");
      // Firefox can retain the previous refresh time until playback resumes.
      timeline.currentTime += idle;
      animation.startTime ??= timeline.currentTime;
      expect(animation.currentTime).toBe(0);
      timeline.currentTime += 90;
      expect(animation.currentTime).toBe(90);
      timeline.currentTime += 90;
      expect(animation.currentTime).toBe(180);
      animation.onfinish?.();
      expect(animation.cancel).toHaveBeenCalledOnce();
      expect(node.style.transform).toContain(
        `scale(${session.getSnapshot().view.zoom})`,
      );
    }
    expect(effects).toHaveLength(3);
  } finally {
    session.close("unmount");
    if (previousTimeline)
      Object.defineProperty(document, "timeline", previousTimeline);
    else Reflect.deleteProperty(document, "timeline");
  }
});

it("continues the active zoom animation when a viewport resize changes its target geometry", async () => {
  const cancelled: number[] = [];
  const animations: Array<{
    from: ImagePresentation;
    to: ImagePresentation;
    time: number;
    finish(): void;
  }> = [];
  const session = await open(
    undefined,
    320,
    240,
    createBrowserImageMotionBoundary(document),
  );
  session.attachImageDisplay({
    render() {},
    animate(from, to, finish) {
      const animation = { from, to, time: 0, finish };
      animations.push(animation);
      return {
        currentTime: () => animation.time,
        cancel() {
          cancelled.push(animations.length - 1);
        },
      };
    },
  });

  session.dispatch({ type: "zoom-in", source: "button" });
  const first = animations[0];
  expect(first?.to.zoom).toBe(0.6);
  if (!first) throw new Error("Zoom animation did not start");
  first.time = 90;
  window.dispatchEvent(new Event("resize"));
  expect(cancelled).toEqual([]);

  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 480,
    height: 360,
  });

  expect(session.getSnapshot().view.zoom).toBeCloseTo(0.9);
  expect(animations).toHaveLength(2);
  expect(animations[1]?.from.zoom).toBeCloseTo(0.5875);
  expect(animations[1]?.to.zoom).toBeCloseTo(0.9);
  expect(cancelled).toEqual([0]);
  session.close("unmount");
});

it.each([
  [100, 100, 1000, 800, "fit-window", 8, 1, 8],
  [100, 1000, 600, 800, "fit-width", 4, 0.8, 4],
  [1000, 100, 800, 600, "fit-height", 4, 0.8, 4],
] as const)("applies dynamic zoom bounds for %s×%s in %s×%s with %s", async (width, height, canvasWidth, canvasHeight, mode, zoom, minZoom, maxZoom) => {
  const session = await open(
    [image("a", width, height)],
    canvasWidth,
    canvasHeight,
  );
  session.dispatch({ type: "set-view-mode", mode, source: "menu" });
  expect(session.getSnapshot().view).toMatchObject({
    mode,
    zoom,
    defaultZoom: zoom,
    minZoom,
    maxZoom,
    relativeZoom: 1,
    offset: { x: 0, y: 0 },
  });
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot().view.zoom).toBe(zoom);
  session.close("unmount");
});

it("steps from an unrounded 36% target to the next directional ten percentage points", async () => {
  const session = await open([image("a", 1000, 1000)], 360, 200);
  session.dispatch({
    type: "set-view-mode",
    mode: "fit-width",
    source: "menu",
  });
  expect(session.getSnapshot().view.zoom).toBe(0.36);
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot().view.zoom).toBe(0.4);
  session.dispatch({ type: "reset-zoom", source: "button" });
  session.dispatch({ type: "zoom-out", source: "menu" });
  expect(session.getSnapshot().view.zoom).toBe(0.3);
  session.close("unmount");
});

it("resets unlocked image zoom and offset on selection while keeping the selected mode and orientation", async () => {
  const session = await open(
    [image("a", 1600, 800), image("b", 800, 1600)],
    800,
    600,
  );
  session.dispatch({
    type: "set-view-mode",
    mode: "fit-height",
    source: "menu",
  });
  session.dispatch({ type: "set-rotation", rotation: -90, source: "menu" });
  session.dispatch({ type: "zoom-in", source: "button" });
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  expect(session.getSnapshot().view).toMatchObject({
    mode: "fit-height",
    rotation: -90,
    zoom: 0.75,
    defaultZoom: 0.75,
    relativeZoom: 1,
    offset: { x: 0, y: 0 },
  });
  session.close("unmount");
});

it("disables true image zoom for the placeholder and restores a retained lock only after trustworthy size and media arrive", async () => {
  let resolveSize: (value: ViewerImage | null) => void = () => {};
  const known = image("a", 1600, 1200);
  const unknown: ViewerImage = {
    id: "b",
    paths: { thumbnail: "/thumbnail/b" },
  };
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: async () => ({ totalCount: 2, images: [] }),
      image: () =>
        new Promise((resolve) => {
          resolveSize = resolve;
        }),
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:thumbnail",
        width: 120,
        height: 80,
        release() {},
      }),
    },
  });
  const session = controller.open(
    {
      listId: "unknown",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      totalCount: 2,
      images: [known, unknown],
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  session.dispatch({ type: "toggle-zoom-lock", source: "button" });
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.display).toBe("thumbnail"),
  );
  expect(session.getSnapshot().view).toMatchObject({
    enabled: false,
    zoom: null,
    lockedZoom: 0.2,
  });
  expect(session.dispatch({ type: "actual-size", source: "menu" })).toBe(
    "ignored",
  );
  expect(session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "ignored",
  );
  expect(
    session.dispatch({
      type: "set-view-mode",
      mode: "original",
      source: "menu",
    }),
  ).toBe("ignored");
  resolveSize(image("b", 3200, 2400));
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.2,
    defaultZoom: 0.1,
    lockedZoom: 0.2,
  });
  session.close("unmount");
});

it("does not resize the canvas for a mobile information drawer and releases feedback timers on closing", async () => {
  const session = await open();
  vi.useFakeTimers();
  try {
    const before = session.getSnapshot().canvas;
    session.dispatch({ type: "toggle-information", source: "button" });
    expect(session.getSnapshot().canvas).toBe(before);
    expect(session.getSnapshot().view.zoom).toBe(0.5);
    session.dispatch({ type: "zoom-in", source: "button" });
    await vi.advanceTimersByTimeAsync(1499);
    expect(session.getSnapshot().view.feedback).toEqual({
      type: "zoom",
      zoom: 0.6,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(session.getSnapshot().view.feedback).toBeNull();
    session.dispatch({ type: "zoom-in", source: "button" });
    session.close("unmount");
    expect(vi.getTimerCount()).toBe(0);
    expect(session.dispatch({ type: "zoom-in", source: "button" })).toBe(
      "ignored",
    );
  } finally {
    session.close("unmount");
    vi.useRealTimers();
  }
});

it("preserves a retained zoom lock when double-click enlargement is clamped to the unchanged default upper bound", async () => {
  const session = await open(
    [image("tiny", 10, 10), image("small", 100, 100)],
    1000,
    800,
  );
  session.dispatch({ type: "toggle-zoom-lock", source: "button" });
  expect(session.getSnapshot().view.lockedZoom).toBe(80);
  session.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  for (let index = 0; index < 2; index++) {
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "mouse",
      x: 0,
      y: 0,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "mouse",
      x: 0,
      y: 0,
    });
  }
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 8,
    defaultZoom: 8,
    maxZoom: 8,
    lockedZoom: 80,
  });
  session.close("unmount");
});
