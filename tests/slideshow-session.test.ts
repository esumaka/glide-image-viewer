import { afterEach, expect, it, vi } from "vitest";
import type { VideoEvent } from "../src/viewer/media/native-video";
import {
  type BrowserLease,
  createViewerController,
  type EntrySnapshot,
  type ViewerCommand,
  type ViewerImage,
  type ViewerSession,
} from "../src/viewer/session";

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

it("draws each browsing position once per random round including the starting and manually visited images", async () => {
  const values = [0.5, 0, 0];
  const session = await open("b", entry, { random: () => values.shift() ?? 0 });
  expect(session.getSnapshot().slideshow.random).toBe(false);
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  const drawn: number[] = [];
  await vi.advanceTimersByTimeAsync(5_000);
  drawn.push(session.getSnapshot().position);
  session.dispatch({ type: "next", source: "button" });
  expect(session.getSnapshot().position).toBe(3);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  for (let index = 0; index < 2; index++) {
    await vi.advanceTimersByTimeAsync(5_000);
    drawn.push(session.getSnapshot().position);
  }
  expect(drawn).toEqual([2, 1, 3]);
  expect(session.getSnapshot().slideshow.playing).toBe(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().slideshow.playing).toBe(false);
});

it("reshuffles complete random rounds without repeating the position across their boundary", async () => {
  const values = [0, 0, 0, 0.5, 0, 0];
  const session = await open("a", entry, { random: () => values.shift() ?? 0 });
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  session.dispatch({ type: "toggle-slideshow-loop", source: "menu" });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  const drawn: number[] = [];
  for (let index = 0; index < 6; index++) {
    await vi.advanceTimersByTimeAsync(5_000);
    drawn.push(session.getSnapshot().position);
  }
  expect(drawn).toEqual([1, 3, 2, 3, 1, 2]);
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().position).toBe(3);
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().position).toBe(1);
});

it("reopens saved slideshow and toolbar preferences with a fresh image pose and stopped playback", async () => {
  let saved: string | null = null;
  const browser: BrowserLease = {
    acquire: () => () => {},
    viewport: () => ({ width: 1280, height: 800 }),
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
    preferences: {
      read: () => saved,
      write(value) {
        saved = value;
      },
    },
  };
  const controller = createViewerController(browser);
  const first = controller.open(entry, "a").session;
  if (!first) throw new Error("Viewer session did not open");
  sessions.push(first);
  await vi.waitFor(() =>
    expect(first.getSnapshot().media.status).toBe("ready"),
  );
  first.dispatch({
    type: "measure-canvas",
    width: 320,
    height: 240,
    source: "layout",
  });
  first.dispatch({ type: "set-slideshow-delay", value: "12", source: "menu" });
  first.dispatch({ type: "toggle-slideshow-loop", source: "menu" });
  first.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  first.dispatch({ type: "toggle-extension", source: "menu" });
  first.dispatch({ type: "toggle-slideshow", source: "button" });
  first.dispatch({ type: "set-view-mode", mode: "fit-width", source: "menu" });
  first.dispatch({ type: "set-rotation", rotation: 90, source: "menu" });
  first.dispatch({ type: "zoom-in", source: "button" });
  first.dispatch({ type: "toggle-zoom-lock", source: "button" });
  expect(first.getSnapshot().view).toMatchObject({
    mode: "fit-width",
    rotation: 90,
    locked: true,
  });
  first.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "mouse",
    x: 100,
    y: 100,
  });
  first.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "mouse",
    x: 110,
    y: 120,
  });
  first.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "mouse",
    x: 110,
    y: 120,
  });
  expect(first.getSnapshot().view.offset).not.toEqual({ x: 0, y: 0 });
  first.close("unmount");
  const second = controller.open(entry, "b").session;
  if (!second) throw new Error("Viewer session did not reopen");
  sessions.push(second);
  await vi.waitFor(() =>
    expect(second.getSnapshot().media.status).toBe("ready"),
  );
  second.dispatch({
    type: "measure-canvas",
    width: 320,
    height: 240,
    source: "layout",
  });
  expect(second.getSnapshot().slideshow).toMatchObject({
    playing: false,
    delay: 12,
    loop: true,
    random: true,
  });
  expect(second.getSnapshot().extensionOpen).toBe(false);
  expect(second.getSnapshot().view).toMatchObject({
    mode: "fit-window",
    rotation: 0,
    locked: false,
    zoom: 0.5,
    relativeZoom: 1,
    offset: { x: 0, y: 0 },
  });
});

it("restarts the current interval when random playback is enabled and resumes sequentially when disabled", async () => {
  const session = await open("b", entry, { random: () => 0 });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(4_000);
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(4_000);
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  await vi.advanceTimersByTimeAsync(4_999);
  expect(session.getSnapshot().position).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().position).toBe(2);
});

it("uses valid random browsing positions after the result count shrinks", async () => {
  let respond:
    | ((value: { totalCount: number; images: readonly ViewerImage[] }) => void)
    | undefined;
  const session = await open(
    "c",
    { ...entry, totalCount: 4 },
    {
      random: () => 0.99,
      data: {
        page: () =>
          new Promise((resolve) => {
            respond = resolve;
          }),
        image: async () => null,
      },
    },
  );
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().position).toBe(4);
  respond?.({ totalCount: 2, images: entry.images.slice(0, 2) });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.getSnapshot()).toMatchObject({
    totalCount: 2,
    position: 2,
    positionValid: true,
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().position).toBe(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot().position).toBe(1);
  session.close("unmount");
  expect(session.getSnapshot().slideshow.playing).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("loads a distant random position directly while retaining bounded image records", async () => {
  const pages: { page: number; per_page: number }[] = [];
  const session = await open(
    "a",
    { ...entry, totalCount: 10_000 },
    {
      random: () => 0.8,
      data: {
        page: async (variables) => {
          const { page, per_page } = variables.filter;
          pages.push({ page, per_page });
          return {
            totalCount: 10_000,
            images: Array.from({ length: 50 }, (_, index) => {
              const position = (page - 1) * 50 + index + 1;
              return {
                id: String(position),
                paths: {
                  thumbnail: `/${position}.thumb`,
                  image: `/${position}.image`,
                },
                visual_files: [
                  { __typename: "ImageFile" as const, width: 640, height: 480 },
                ],
              };
            }),
          };
        },
        image: async () => null,
      },
    },
  );
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  session.dispatch({ type: "toggle-slideshow", source: "button" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.getSnapshot()).toMatchObject({
    position: 8001,
    image: { id: "8001" },
  });
  expect(pages).toContainEqual({ page: 161, per_page: 50 });
  expect(pages.every((page) => page.per_page === 50)).toBe(true);
  expect(pages.length).toBeLessThan(10);
  expect(session.getSnapshot().resources.cachedRecords).toBeLessThanOrEqual(
    1000,
  );
});

it("follows the layout default until the toolbar visibility is explicitly chosen", async () => {
  let width = 1280;
  const session = await open("a", entry, {
    viewport: () => ({ width, height: 800 }),
  });
  const measure = () =>
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 600,
      height: 400,
    });
  expect(session.getSnapshot().extensionOpen).toBe(true);
  measure();
  width = 390;
  measure();
  expect(session.getSnapshot().extensionOpen).toBe(false);
  session.dispatch({ type: "toggle-extension", source: "menu" });
  expect(session.getSnapshot().extensionOpen).toBe(true);
  width = 1280;
  measure();
  width = 390;
  measure();
  expect(session.getSnapshot().extensionOpen).toBe(true);
});

it("keeps toolbar visibility responsive after reopening when only slideshow preferences were saved", () => {
  let width = 1280;
  let saved: string | null = null;
  const controller = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width, height: 800 }),
    preferences: {
      read: () => saved,
      write(value) {
        saved = value;
      },
    },
  });
  const first = controller.open(entry, "a").session;
  if (!first) throw new Error("Viewer session did not open");
  sessions.push(first);
  first.dispatch({ type: "set-slideshow-delay", value: "9", source: "menu" });
  first.close("unmount");
  width = 390;
  const second = controller.open(entry, "a").session;
  if (!second) throw new Error("Viewer session did not reopen");
  sessions.push(second);
  expect(second.getSnapshot().slideshow.delay).toBe(9);
  expect(second.getSnapshot().extensionOpen).toBe(false);
  width = 1280;
  second.dispatch({
    type: "measure-canvas",
    width: 600,
    height: 400,
    source: "layout",
  });
  expect(second.getSnapshot().extensionOpen).toBe(true);
});

it.each([
  ["delay", "12", { delay: 5, loop: true, random: true }, false],
  ["loop", 1, { delay: 12, loop: false, random: true }, false],
  ["random", "true", { delay: 12, loop: true, random: false }, false],
  ["extensionOpen", 0, { delay: 12, loop: true, random: true }, true],
] as const)("recovers only a damaged %s preference", async (field, value, expected, extensionOpen) => {
  const session = await open("a", entry, {
    viewport: () => ({ width: 1280, height: 800 }),
    preferences: {
      read: () =>
        JSON.stringify({
          delay: 12,
          loop: true,
          random: true,
          extensionOpen: false,
          [field]: value,
        }),
      write() {},
    },
  });
  expect(session.getSnapshot().slideshow).toMatchObject(expected);
  expect(session.getSnapshot().extensionOpen).toBe(extensionOpen);
});

it.each([
  "{broken",
  "null",
  "[]",
  '"text"',
])("uses defaults for malformed saved preferences %s", async (saved) => {
  const session = await open("a", entry, {
    preferences: { read: () => saved, write() {} },
  });
  expect(session.getSnapshot().slideshow).toMatchObject({
    delay: 5,
    loop: false,
    random: false,
    playing: false,
  });
});

it("continues browsing when preference storage refuses reads and writes", async () => {
  const session = await open("a", entry, {
    preferences: {
      read() {
        throw new Error("Storage unavailable");
      },
      write() {
        throw new Error("Storage full");
      },
    },
  });
  session.dispatch({ type: "set-slideshow-delay", value: "1", source: "menu" });
  session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
  session.dispatch({ type: "toggle-extension", source: "menu" });
  session.dispatch({ type: "next", source: "button" });
  expect(session.getSnapshot().position).toBe(2);
  expect(session.getSnapshot().slideshow).toMatchObject({
    delay: 1,
    random: true,
  });
  session.close("unmount");
  expect(session.getSnapshot().status).toBe("closed");
  expect(vi.getTimerCount()).toBe(0);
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
    animate() {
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

it.each([
  false,
  true,
])("stops when the browsing set becomes empty with random=%s", async (random) => {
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
  if (random)
    session.dispatch({ type: "toggle-slideshow-random", source: "menu" });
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
