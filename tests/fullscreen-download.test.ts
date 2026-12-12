import { afterEach, expect, it, vi } from "vitest";
import { createBrowserLease } from "../src/host/browser/browser";
import { createBrowserFullscreenTarget } from "../src/host/browser/capabilities";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "browser-actions",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
  totalCount: 1,
  images: [
    {
      id: "a",
      paths: { image: "/image/a/image", thumbnail: "/thumb/a" },
      visual_files: [
        {
          id: "file-a",
          __typename: "ImageFile",
          basename: "original.png",
          width: 640,
          height: 480,
        },
      ],
    },
  ],
};

const nativeDescriptors = new Map(
  [
    "fullscreenElement",
    "fullscreenEnabled",
    "exitFullscreen",
    "permissionsPolicy",
  ].map((name) => [name, Object.getOwnPropertyDescriptor(document, name)]),
);

afterEach(() => {
  vi.restoreAllMocks();
  for (const [name, descriptor] of nativeDescriptors) {
    if (descriptor) Object.defineProperty(document, name, descriptor);
    else Reflect.deleteProperty(document, name);
  }
  document.body.replaceChildren();
});

it("shows fullscreen only after the native event confirms this viewer and keeps the same session on system exit", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let element: Element | null = null;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {},
  });
  const controller = createViewerController({ acquire: () => () => {} });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  expect(
    session.dispatch({ type: "toggle-fullscreen", source: "button" }),
  ).toBe("accepted");
  await Promise.resolve();
  expect(session.getSnapshot().browserActions.fullscreen).toBe(false);
  element = root;
  document.dispatchEvent(new Event("fullscreenchange"));
  expect(session.getSnapshot().browserActions.fullscreen).toBe(true);
  element = null;
  document.dispatchEvent(new Event("fullscreenchange"));
  expect(controller.getSession()).toBe(session);
  expect(session.getSnapshot()).toMatchObject({
    status: "open",
    image: { id: "a" },
    browserActions: { fullscreen: false },
  });
  session.close("unmount");
  await session.whenClosed();
});

it("reports a known embedding denial, lets the user retry a rejected request, and preserves browsing state", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  let allowed = false;
  let rejected = true;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: null,
  });
  Object.defineProperty(document, "permissionsPolicy", {
    configurable: true,
    value: { allowsFeature: () => allowed },
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {
      if (rejected)
        throw new DOMException("User activation was denied", "NotAllowedError");
    },
  });
  const controller = createViewerController({
    acquire: () => () => {},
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
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.zoom).toBe(0.5));
  session.dispatch({ type: "zoom-in", source: "button" });
  session.dispatch({ type: "set-rotation", source: "button", rotation: 90 });
  session.dispatch({ type: "toggle-information", source: "button" });
  const before = session.getSnapshot();
  session.dispatch({ type: "toggle-fullscreen", source: "button" });
  expect(session.getSnapshot().browserActions).toMatchObject({
    fullscreen: false,
    error: "fullscreen-permission",
  });
  session.dispatch({ type: "dismiss-browser-error", source: "button" });
  allowed = true;
  session.dispatch({ type: "toggle-fullscreen", source: "keyboard" });
  await vi.waitFor(() =>
    expect(session.getSnapshot().browserActions.error).toBe(
      "fullscreen-denied",
    ),
  );
  session.dispatch({ type: "dismiss-browser-error", source: "button" });
  rejected = false;
  session.dispatch({ type: "toggle-fullscreen", source: "button" });
  await Promise.resolve();
  expect(session.getSnapshot()).toMatchObject({
    image: before.image,
    informationOpen: before.informationOpen,
    view: before.view,
    browserActions: { fullscreen: false, error: null },
  });
  session.close("unmount");
  await session.whenClosed();
  delete (document as Document & { permissionsPolicy?: unknown })
    .permissionsPolicy;
});

it("shares button and F operations, leaves native Escape to the browser, and uses the existing canvas geometry after exit", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let element: Element | null = null;
  let requests = 0;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {
      requests += 1;
      element = root;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: async () => {
      element = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  const controller = createViewerController({
    ...createBrowserLease(document, new EventTarget()),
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
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.zoom).toBe(0.5));
  root.dispatchEvent(
    new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true }),
  );
  expect(requests).toBe(1);
  expect(session.getSnapshot().browserActions.fullscreen).toBe(true);
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 640,
    height: 480,
  });
  expect(session.getSnapshot().view.zoom).toBe(1);
  const nativeEscape = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  root.dispatchEvent(nativeEscape);
  expect(nativeEscape.defaultPrevented).toBe(false);
  expect(controller.getSession()).toBe(session);
  element = null;
  document.dispatchEvent(new Event("fullscreenchange"));
  root.dispatchEvent(
    new KeyboardEvent("keyup", { key: "Escape", bubbles: true }),
  );
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  expect(session.getSnapshot()).toMatchObject({
    status: "open",
    image: { id: "a" },
    view: { zoom: 0.5, relativeZoom: 1, offset: { x: 0, y: 0 } },
  });
  root.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(controller.getSession()).toBeNull();
  await session.whenClosed();
});

it.each([
  true,
  false,
])("settles an interrupted fullscreen request on close without exiting a foreign owner (viewer owns: %s)", async (owns) => {
  const root = document.body.appendChild(document.createElement("div"));
  const foreign = document.body.appendChild(document.createElement("div"));
  let element: Element | null = null;
  let resolveRequest: () => void = () => {};
  let requests = 0;
  let exits = 0;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: () => {
      requests += 1;
      return new Promise<void>((resolve) => {
        resolveRequest = resolve;
      });
    },
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: async () => {
      exits += 1;
      element = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  const controller = createViewerController({ acquire: () => () => {} });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({ type: "toggle-fullscreen", source: "button" });
  session.dispatch({ type: "toggle-fullscreen", source: "keyboard" });
  expect(requests).toBe(1);
  session.close("button");
  expect(controller.getSession()).toBeNull();
  expect(
    session.dispatch({ type: "toggle-fullscreen", source: "button" }),
  ).toBe("ignored");
  element = owns ? root : foreign;
  document.dispatchEvent(new Event("fullscreenchange"));
  resolveRequest();
  await session.whenClosed();
  expect(exits).toBe(owns ? 1 : 0);
  expect(element).toBe(owns ? null : foreign);
  expect(session.getSnapshot()).toMatchObject({
    status: "closed",
    browserActions: { error: null },
  });
  document.dispatchEvent(new Event("fullscreenchange"));
  expect(controller.getSession()).toBeNull();
});

it.each([
  { type: "ImageFile", filename: "photo.png" },
  { type: "VideoFile", filename: "animation.gif" },
  { type: "VideoFile", filename: "clip.mp4" },
] as const)("downloads the current $filename primary file through the native browser without changing browsing state", ({
  type,
  filename,
}) => {
  const downloads: { url: string; filename: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ url: this.href, filename: this.download });
  });
  const controller = createViewerController(
    createBrowserLease(document, new EventTarget()),
  );
  const session = controller.open(
    {
      ...entry,
      images: [
        {
          ...entry.images[0],
          id: "a",
          title: "Different title",
          paths: {
            image: "/image/a/image?t=checksum",
            thumbnail: "/generated/thumb.jpg",
          },
          visual_files: [
            {
              id: "main",
              __typename: type,
              basename: filename,
              width: 640,
              height: 480,
            },
            {
              id: "attachment",
              __typename: "ImageFile",
              basename: "wrong.jpg",
              width: 1,
              height: 1,
            },
          ],
        },
      ],
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  const before = session.getSnapshot();
  expect(session.dispatch({ type: "download-original", source: "menu" })).toBe(
    "accepted",
  );
  expect(downloads).toEqual([
    { url: new URL("/image/a/image?t=checksum", location.href).href, filename },
  ]);
  expect(session.getSnapshot()).toMatchObject({
    position: before.position,
    image: before.image,
    view: before.view,
    browserActions: { error: null },
  });
  expect(document.querySelectorAll("a[download]")).toHaveLength(0);
  session.close("unmount");
  expect(controller.getSession()).toBeNull();
});

it("uses the unknown fullscreen fallback when native support exists but the page cannot enter", () => {
  const root = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: null,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: false,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {},
  });
  const controller = createViewerController({ acquire: () => () => {} });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({ type: "toggle-fullscreen", source: "button" });
  expect(session.getSnapshot().browserActions.error).toBe(
    "fullscreen-unavailable",
  );
  session.close("unmount");
});

it("reports a native download launch failure without navigating or blocking close", () => {
  const initialUrl = location.href;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    throw new Error("Browser launch failed");
  });
  const controller = createViewerController(
    createBrowserLease(document, new EventTarget()),
  );
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({ type: "download-original", source: "menu" });
  expect(session.getSnapshot()).toMatchObject({
    position: 1,
    image: { id: "a" },
    browserActions: { error: "download-failed" },
  });
  expect(location.href).toBe(initialUrl);
  expect(document.querySelectorAll("a[download]")).toHaveLength(0);
  session.close("unmount");
  expect(controller.getSession()).toBeNull();
});

it("uses the selected main file after navigation and never substitutes a thumbnail when it is unavailable", () => {
  const downloads: { url: string; filename: string }[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    download: (file) => downloads.push(file),
  });
  const session = controller.open(
    {
      ...entry,
      totalCount: 3,
      images: [
        entry.images[0] ?? { id: "a", paths: {} },
        {
          id: "b",
          paths: { image: "/image/b/image" },
          visual_files: [{ width: 1, height: 1, path: "C:/media/second.gif" }],
        },
        {
          id: "c",
          paths: { thumbnail: "/thumb/only" },
          visual_files: [{ width: 1, height: 1, basename: "missing.png" }],
        },
      ],
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({ type: "next", source: "button" });
  session.dispatch({ type: "download-original", source: "menu" });
  expect(downloads).toEqual([
    { url: "/image/b/image", filename: "second.gif" },
  ]);
  session.dispatch({ type: "next", source: "button" });
  session.dispatch({ type: "download-original", source: "menu" });
  expect(session.getSnapshot()).toMatchObject({
    position: 3,
    browserActions: { error: "download-unavailable" },
  });
  expect(downloads).toHaveLength(1);
  session.close("unmount");
});

it("ignores a late fullscreen rejection after close and releases its native listener", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let rejectRequest: (reason: unknown) => void = () => {};
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: null,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: () =>
      new Promise<void>((_resolve, reject) => {
        rejectRequest = reject;
      }),
  });
  const removed = vi.spyOn(document, "removeEventListener");
  const controller = createViewerController({ acquire: () => () => {} });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({ type: "toggle-fullscreen", source: "button" });
  session.close("unmount");
  rejectRequest(new DOMException("Closed", "NotAllowedError"));
  await session.whenClosed();
  expect(controller.getSession()).toBeNull();
  expect(session.getSnapshot().browserActions.error).toBeNull();
  expect(removed.mock.calls.some(([type]) => type === "fullscreenchange")).toBe(
    true,
  );
});

it("exits fullscreen owned by a descendant of this viewer when closing", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const child = root.appendChild(document.createElement("video"));
  let element: Element | null = child;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: async () => {
      element = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  const controller = createViewerController({ acquire: () => () => {} });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  expect(session.getSnapshot().browserActions.fullscreen).toBe(false);
  session.close("unmount");
  await session.whenClosed();
  expect(element).toBeNull();
});

it("arbitrates fullscreen and download with active canvas input and accepts them after a geometry interruption", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let element: Element | null = null;
  const downloads: string[] = [];
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {
      element = root;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: async () => {
      element = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  const controller = createViewerController({
    acquire: () => () => {},
    download: (file) => downloads.push(file.url),
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
  });
  const session = controller.open(entry, "a").session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  expect(
    session.dispatch({ type: "toggle-fullscreen", source: "keyboard" }),
  ).toBe("ignored");
  expect(session.dispatch({ type: "download-original", source: "menu" })).toBe(
    "ignored",
  );
  expect(element).toBeNull();
  expect(downloads).toEqual([]);
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 640,
    height: 480,
  });
  expect(
    session.dispatch({ type: "toggle-fullscreen", source: "button" }),
  ).toBe("accepted");
  expect(session.getSnapshot()).toMatchObject({
    controlsVisible: true,
    view: { zoom: 1 },
    browserActions: { fullscreen: true },
  });
  session.dispatch({ type: "download-original", source: "menu" });
  expect(downloads).toEqual(["/image/a/image"]);
  session.close("unmount");
  await session.whenClosed();
  expect(element).toBeNull();
  expect(controller.getSession()).toBeNull();
});

it("keeps filmstrip selection and geometry through native fullscreen, downloads that selection, and drains both owners on close", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  let element: Element | null = null;
  let width = 1024;
  let time = 0;
  let sequence = 0;
  const frames = new Map<number, () => void>();
  let finishExit: (() => void) | null = null;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(root, "requestFullscreen", {
    configurable: true,
    value: async () => {
      element = root;
      document.dispatchEvent(new Event("fullscreenchange"));
    },
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: () =>
      new Promise<void>((resolve) => {
        finishExit = () => {
          element = null;
          document.dispatchEvent(new Event("fullscreenchange"));
          resolve();
        };
      }),
  });
  const downloads: { url: string; filename: string }[] = [];
  const cancelled = vi.fn();
  const controller = createViewerController({
    acquire: () => () => {},
    download: (file) => downloads.push(file),
    viewport: () => ({ width, height: 800 }),
    motion: {
      now: () => time,
      requestFrame(callback) {
        frames.set(++sequence, callback);
        return sequence;
      },
      cancelFrame(id) {
        frames.delete(id);
      },
      reducedMotion: () => false,
    },
  });
  const session = controller.open(
    {
      ...entry,
      totalCount: 3,
      images: Array.from({ length: 3 }, (_, index) => ({
        id: String(index + 1),
        paths: { image: `/image/${index + 1}/image` },
        visual_files: [
          { width: 640, height: 480, basename: `photo-${index + 1}.png` },
        ],
      })),
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.attachFullscreenTarget(createBrowserFullscreenTarget(root));
  session.attachFilmstripDisplay({
    render() {},
    animate: () => ({ currentTime: () => 100, cancel: cancelled }),
  });
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 694,
    height: 800,
  });
  expect(
    session.dispatch({
      type: "select-filmstrip",
      source: "filmstrip",
      position: 2,
    }),
  ).toBe("accepted");
  expect(
    session.dispatch({ type: "toggle-fullscreen", source: "button" }),
  ).toBe("accepted");
  session.dispatch({ type: "toggle-information", source: "button" });
  width = 1023;
  session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 1023,
    height: 768,
  });
  expect(session.getSnapshot()).toMatchObject({
    position: 2,
    image: { id: "2" },
    browserActions: { fullscreen: true, error: null },
    filmstrip: { center: 511.5, height: 46, gap: 6 },
  });
  expect(session.getSnapshot().filmstrip).toMatchObject({
    visible: false,
    items: [],
  });
  session.dispatch({ type: "toggle-information", source: "button" });
  expect(session.getSnapshot().filmstrip.visible).toBe(false);
  time = 2000;
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback();
  const selected = session
    .getSnapshot()
    .filmstrip.items.find((item) => item.position === 2);
  expect(selected).toBeDefined();
  if (!selected) throw new Error("Selected filmstrip item is missing");
  expect(selected.x + selected.width / 2).toBe(511.5);
  expect(session.dispatch({ type: "download-original", source: "menu" })).toBe(
    "accepted",
  );
  expect(downloads).toEqual([
    { url: "/image/2/image", filename: "photo-2.png" },
  ]);
  session.dispatch({
    type: "select-filmstrip",
    source: "filmstrip",
    position: 3,
  });
  const beforeClose = cancelled.mock.calls.length;
  let closed = false;
  session.close("unmount");
  void session.whenClosed().then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(cancelled.mock.calls.length).toBeGreaterThan(beforeClose);
  expect(closed).toBe(false);
  expect(controller.getSession()).toBeNull();
  await vi.waitFor(() => expect(finishExit).not.toBeNull());
  if (!finishExit) throw new Error("Native fullscreen exit was not requested");
  (finishExit as () => void)();
  await session.whenClosed();
  expect(element).toBeNull();
  expect(session.getSnapshot()).toMatchObject({
    status: "closed",
    filmstrip: { visible: false, items: [] },
  });
});
