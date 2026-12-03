import { afterEach, expect, it, vi } from "vitest";
import type { VideoEvent } from "../src/native-video";
import {
  type BrowserLease,
  createViewerController,
  type EntrySnapshot,
  type ViewerCommand,
  type ViewerImage,
  type ViewerSession,
} from "../src/viewer-session";

const sessions: ViewerSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close("unmount");
  vi.useRealTimers();
});

it("applies a new delay immediately while loop changes only affect the next boundary", async () => {
  const session = await open("c");
  session.dispatch({ type: "toggle-slideshow", source: "keyboard" });
  await vi.advanceTimersByTimeAsync(2_000);
  session.dispatch({ type: "set-slideshow-delay", value: "3", source: "menu" });
  await vi.advanceTimersByTimeAsync(2_000);
  session.dispatch({ type: "toggle-slideshow-loop", source: "menu" });
  await vi.advanceTimersByTimeAsync(999);
  expect(session.getSnapshot().position).toBe(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(1);
  expect(session.getSnapshot().slideshow).toMatchObject({
    playing: true,
    delay: 3,
    loop: true,
  });
  for (const [value, expected] of [
    ["", 3],
    ["0", 1],
    ["99", 60],
    ["12", 12],
  ] as const) {
    expect(
      session.dispatch({ type: "set-slideshow-delay", value, source: "menu" }),
    ).toBe("accepted");
    expect(session.getSnapshot().slideshow.delay).toBe(expected);
  }
  for (const value of ["123", "-1", "1.5", "a"]) {
    expect(
      session.dispatch({ type: "set-slideshow-delay", value, source: "menu" }),
    ).toBe("invalid");
  }
});

const entry: EntrySnapshot = {
  listId: "slideshow",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
  totalCount: 3,
  images: ["a", "b", "c"].map((id) => ({
    id,
    paths: { thumbnail: `/${id}.thumb`, image: `/${id}.image` },
    visual_files: [{ __typename: "ImageFile", width: 640, height: 480 }],
  })),
};

async function open(
  imageId = "a",
  data = entry,
  options: Partial<BrowserLease> = {},
) {
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
    ...options,
  }).open(data, imageId).session;
  if (!session) throw new Error("Viewer session did not open");
  sessions.push(session);
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.status).toBe("ready"),
  );
  vi.useFakeTimers();
  return session;
}

it("plays from the current image and gives the last image a complete interval before stopping", async () => {
  const session = await open("b");
  expect(session.getSnapshot().slideshow).toMatchObject({
    playing: false,
    delay: 5,
    loop: false,
  });
  expect(session.dispatch({ type: "toggle-slideshow", source: "button" })).toBe(
    "accepted",
  );
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(3);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(3);
  expect(session.getSnapshot().slideshow.playing).toBe(false);
});

it("waits for displayable media then keeps its original deadline when the second media becomes ready", async () => {
  vi.useFakeTimers();
  const pending = new Map<string, (response: Response) => void>();
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: (url) => new Promise((resolve) => pending.set(url, resolve)),
      decode: async () => ({
        url: "data:ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
  }).open(entry, "a").session;
  if (!session) throw new Error("Viewer session did not open");
  sessions.push(session);
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(8_000);
  expect(session.getSnapshot().position).toBe(1);
  expect(session.getSnapshot().slideshow).toMatchObject({
    playing: true,
    paused: true,
  });
  pending.get("/a.thumb")?.(new Response(new Uint8Array([1])));
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot().media.display).toBe("thumbnail");
  await vi.advanceTimersByTimeAsync(2_000);
  pending.get("/a.image")?.(new Response(new Uint8Array([1])));
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot().media.display).toBe("original");
  await vi.advanceTimersByTimeAsync(2_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
});

it("restarts after manual adjacent navigation and stops for a manual wrap or direct selection", async () => {
  const session = await open();
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(4_000);
  session.dispatch({ type: "next", source: "keyboard" });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(3);
  session.dispatch({ type: "next", source: "button" });
  expect(session.getSnapshot().position).toBe(1);
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.dispatch({ type: "previous", source: "keyboard" });
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.dispatch({ type: "jump", position: 2, source: "position" });
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.dispatch({
    type: "select-filmstrip",
    position: 1,
    source: "filmstrip",
  });
  expect(session.getSnapshot().slideshow.playing).toBe(false);
});

it("pauses during a main-image gesture and its zoom animation, then gives the settled image a full interval", async () => {
  const session = await open("a", entry, {
    motion: {
      now: () => Date.now(),
      requestFrame: (callback) => window.setTimeout(callback, 16),
      cancelFrame: (id) => window.clearTimeout(id),
      reducedMotion: () => false,
    },
  });
  session.dispatch({
    type: "measure-canvas",
    width: 320,
    height: 240,
    source: "layout",
  });
  session.attachImageDisplay({ render() {} });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(4_000);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "mouse",
    x: 100,
    y: 100,
  });
  expect(
    session.dispatch({ type: "toggle-slideshow", source: "keyboard" }),
  ).toBe("ignored");
  await vi.advanceTimersByTimeAsync(6_000);
  expect(session.getSnapshot().position).toBe(1);
  expect(session.getSnapshot().slideshow).toMatchObject({
    playing: true,
    paused: true,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "mouse",
    x: 100,
    y: 100,
  });
  session.dispatch({ type: "zoom-in", source: "button" });
  expect(session.getSnapshot().slideshow.paused).toBe(true);
  await vi.advanceTimersByTimeAsync(192);
  expect(session.getSnapshot().slideshow.paused).toBe(false);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
});

it("pauses in the background, restarts on return, and releases visibility and timers on close", async () => {
  let visible = true;
  const listeners = new Set<() => void>();
  const session = await open("a", entry, {
    visibility: {
      visible: () => visible,
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(4_000);
  visible = false;
  for (const listener of listeners) listener();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(session.getSnapshot().position).toBe(1);
  expect(session.getSnapshot().slideshow).toMatchObject({
    playing: true,
    paused: true,
  });
  visible = true;
  for (const listener of listeners) listener();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
  session.close("unmount");
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  expect(listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(session.getSnapshot().position).toBe(2);
});

it("stops for explicit video playback and releases an active paused player before starting a slideshow", async () => {
  let report: ((event: VideoEvent) => void) | undefined;
  const release = vi.fn();
  const data: EntrySnapshot = {
    ...entry,
    images: entry.images.map((image, index) =>
      index === 0
        ? {
            ...image,
            visual_files: [
              {
                __typename: "VideoFile",
                video_codec: "h264",
                width: 640,
                height: 480,
              },
            ],
          }
        : image,
    ),
  };
  const session = await open("a", data, {
    video: {
      create(_url, listener) {
        report = listener;
        return { mount() {}, play: async () => {}, release };
      },
    },
  });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.dispatch({ type: "play-video", source: "button" });
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  report?.({ type: "playing" });
  report?.({ type: "pause" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.getSnapshot().position).toBe(1);
  session.dispatch({ type: "toggle-slideshow", source: "keyboard" });
  expect(release).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().media.video.active).toBe(false);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
  session.dispatch({ type: "previous", source: "button" });
  session.dispatch({ type: "play-video", source: "button" });
  report?.({ type: "ended" });
  expect(session.getSnapshot().slideshow.playing).toBe(false);
});

it.each([
  "wheel",
  "touch",
] as const)("stops on filmstrip %s input and remains stopped after it finishes", async (kind) => {
  const session = await open("a", entry, {
    viewport: () => ({ width: 1280, height: 800 }),
  });
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 800,
    height: 600,
  });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  if (kind === "wheel") {
    expect(
      session.handleFilmstripInput({
        type: "wheel",
        deltaX: 4,
        deltaY: 0,
        deltaMode: 0,
      }),
    ).toBe("accepted");
  } else {
    session.handleFilmstripInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "touch",
      x: 200,
      y: 0,
    });
    session.handleFilmstripInput({
      type: "pointermove",
      pointerId: 1,
      pointerType: "touch",
      x: 180,
      y: 0,
    });
    session.handleFilmstripInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "touch",
      x: 180,
      y: 0,
    });
  }
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(session.getSnapshot().slideshow.playing).toBe(false);
});

it("stops on explicit thumbnail and original failures without treating a placeholder as ready", async () => {
  vi.useFakeTimers();
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => {
        throw new Error("Media unavailable");
      },
      decode: async () => {
        throw new Error("Decode must not run");
      },
    },
  }).open(entry, "a").session;
  if (!session) throw new Error("Viewer session did not open");
  sessions.push(session);
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot().media.thumbnail.status).toBe("failed");
  expect(session.getSnapshot().media.original.status).toBe("failed");
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.getSnapshot().position).toBe(1);
});

it("does not advance while the mobile information handle owns a pointer", async () => {
  const session = await open("a", entry, {
    viewport: () => ({ width: 390, height: 844 }),
  });
  session.dispatch({ type: "toggle-information", source: "button" });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.handleInformationInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 100,
    y: 100,
  });
  await vi.advanceTimersByTimeAsync(6_000);
  expect(session.getSnapshot().position).toBe(1);
  session.handleInformationInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 100,
    y: 100,
  });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
});

it.each<ViewerCommand>([
  { type: "zoom-in", source: "button" },
  { type: "set-rotation", rotation: 90, source: "menu" },
  { type: "set-view-mode", mode: "fit-width", source: "menu" },
])("restarts the interval after accepted $type image operations", async (command) => {
  const session = await open();
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(session.dispatch(command)).toBe("accepted");
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
});

it("keeps automatic navigation and conflicting playback commands out of a settling main swipe", async () => {
  let finish: (() => void) | undefined;
  const session = await open("a", entry, {
    motion: {
      now: () => Date.now(),
      requestFrame: (cb) => window.setTimeout(cb, 16),
      cancelFrame: (id) => window.clearTimeout(id),
      reducedMotion: () => false,
    },
  });
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 400,
    height: 300,
  });
  session.attachMainSwipeDisplay({
    render() {},
    animate(_spring, done) {
      finish = done;
      return { currentTime: () => 0, cancel() {} };
    },
  });
  session.attachFilmstripDisplay({
    render() {},
    animateProgress() {
      return { currentTime: () => 0, cancel() {} };
    },
  });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 300,
    y: 100,
  });
  await vi.advanceTimersByTimeAsync(200);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 100,
    y: 100,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 100,
    y: 100,
  });
  expect(session.getSnapshot().position).toBe(2);
  expect(session.getSnapshot().mainSwipe.settling).toBe(true);
  expect(session.dispatch({ type: "toggle-slideshow", source: "button" })).toBe(
    "ignored",
  );
  expect(session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "ignored",
  );
  await vi.advanceTimersByTimeAsync(6_000);
  expect(session.getSnapshot().position).toBe(2);
  finish?.();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(3);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
});

it("disables playback for a single image", async () => {
  const session = await open("a", {
    ...entry,
    totalCount: 1,
    images: entry.images.slice(0, 1),
  });
  expect(session.dispatch({ type: "toggle-slideshow", source: "button" })).toBe(
    "ignored",
  );
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  session.close("unmount");
  expect(vi.getTimerCount()).toBe(0);
});

it("stops when the browsing set becomes empty", async () => {
  let respond:
    | ((value: { totalCount: number; images: readonly ViewerImage[] }) => void)
    | undefined;
  const session = await open(
    "a",
    { ...entry, totalCount: 4 },
    {
      data: {
        page: () =>
          new Promise((resolve) => {
            respond = resolve;
          }),
        image: async () => null,
      },
    },
  );
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  respond?.({ totalCount: 0, images: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot().dataStatus).toBe("empty");
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.getSnapshot().totalCount).toBe(0);
  expect(session.getSnapshot().positionValid).toBe(false);
});

it("never carries playback or old deadlines into a replacement viewer session", async () => {
  const controller = createViewerController({ acquire: () => () => {} });
  const first = controller.open(entry, "a").session;
  if (!first) throw new Error("Viewer session did not open");
  sessions.push(first);
  vi.useFakeTimers();
  first.dispatch({ type: "toggle-slideshow", source: "button" });
  first.dispatch({ type: "set-slideshow-delay", value: "1", source: "menu" });
  first.dispatch({ type: "toggle-slideshow-loop", source: "menu" });
  controller.open(entry, "b");
  const second = controller.getSession();
  if (!second) throw new Error("Replacement session did not open");
  sessions.push(second);
  expect(first.getSnapshot().status).toBe("closed");
  expect(second.getSnapshot().slideshow).toMatchObject({
    playing: false,
    delay: 5,
    loop: false,
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(second.getSnapshot().position).toBe(2);
});
