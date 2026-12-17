import {
  ApolloClient,
  ApolloLink,
  InMemoryCache,
  Observable,
} from "@apollo/client";
import React, { act, useMemo } from "react";
import * as ReactDOM from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserLease } from "../src/host/browser/browser";
import { installImageViewer } from "../src/host/stash/install";
import type {
  HostFilterModel,
  HostPatch,
  StashPluginApi,
} from "../src/host/stash/types";
import type { VideoEvent } from "../src/viewer/media/native-video";
import type { ViewerImage } from "../src/viewer/session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

it.each([
  "grid",
  "wall",
])("ignores a captured %s image callback after its source unmounts", async (mode) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, { acquire: () => () => {} });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const native = vi.fn();
  let captured: React.MouseEventHandler | undefined;
  function Content(props: {
    onPreview?: (index: number, event: React.MouseEvent) => void;
    handleImageOpen?: (index: number) => void;
  }) {
    captured = (event) =>
      mode === "grid"
        ? props.onPreview?.(0, event)
        : props.handleImageOpen?.(0);
    return <button type="button" data-late-image onClick={captured} />;
  }
  const filter = makeFilter();
  const images = [{ id: "late-image", paths: { thumbnail: null } }];
  const List = host.patched<import("../src/host/stash/types").ImageListProps>(
    "ImageList",
    (props) => (
      <Content
        {...props}
        {...(mode === "grid"
          ? { onPreview: native }
          : { handleImageOpen: native })}
      />
    ),
  );
  const Filtered = host.patched<{ view: string }>("FilteredImageList", () => (
    <List filter={filter} images={images} totalCount={72} />
  ));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      <App>
        <Filtered view="images" />
      </App>,
    ),
  );
  const late = captured;
  if (!late) throw new Error("The image callback was not captured.");
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-late-image]")?.click(),
  );
  expect(controller.getSession()).not.toBeNull();
  await act(async () => root?.render(<App />));
  expect(controller.getSession()).toBeNull();
  await act(async () =>
    root?.render(
      <App>
        <button type="button" data-late-replay onClick={late} />
      </App>,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-late-replay]")?.click(),
  );
  expect(controller.getSession()).toBeNull();
  expect(native).not.toHaveBeenCalled();
});

it.each([
  "button",
  "scrubber",
])("ignores a captured gallery %s callback after its source unmounts", async (mode) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: () => new Promise(() => {}), image: async () => null },
  });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const native = vi.fn();
  let captured: React.MouseEventHandler | undefined;
  function Preview(props: {
    gallery: { id: string };
    onPreview: React.MouseEventHandler;
    onScrubberClick(index: number): void;
  }) {
    captured = (event) =>
      mode === "button" ? props.onPreview(event) : props.onScrubberClick(1);
    return <button type="button" data-late-gallery onClick={captured} />;
  }
  const gallery = {
    id: "late-gallery",
    image_count: 3,
    paths: { cover: null, preview: "/preview" },
  };
  const Card = host.patched<{ gallery: typeof gallery; selecting: boolean }>(
    "GalleryCard.Image",
    (props) => (
      <Preview
        gallery={props.gallery}
        onPreview={native}
        onScrubberClick={native}
      />
    ),
  );
  const List = host.patched<{ galleries: readonly (typeof gallery)[] }>(
    "GalleryList",
    () => <Card gallery={gallery} selecting={false} />,
  );
  const Filtered = host.patched<{ view: string }>("FilteredGalleryList", () => (
    <List galleries={[gallery]} />
  ));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      <App>
        <Filtered view="galleries" />
      </App>,
    ),
  );
  const late = captured;
  if (!late) throw new Error("The gallery callback was not captured.");
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-late-gallery]")?.click(),
  );
  expect(controller.getSession()).not.toBeNull();
  await act(async () => root?.render(<App />));
  expect(controller.getSession()).toBeNull();
  await act(async () =>
    root?.render(
      <App>
        <button type="button" data-late-replay onClick={late} />
      </App>,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-late-replay]")?.click(),
  );
  expect(controller.getSession()).toBeNull();
  expect(native).not.toHaveBeenCalled();
});

it.each([
  false,
  true,
])("presents a shared pull-down across the real viewer with reduced motion %s", async (reduced) => {
  const host = createHost();
  const frames = new Map<number, () => void>();
  let sequence = 0;
  let time = 0;
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    viewport: () => ({ width: 1280, height: window.innerHeight }),
    motion: {
      now: () => time,
      reducedMotion: () => reduced,
      requestFrame(callback) {
        frames.set(++sequence, callback);
        return sequence;
      },
      cancelFrame(id) {
        frames.delete(id);
      },
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
  });
  const page = hostPage(host, "pull-down", undefined, {
    paths: { thumbnail: "/thumb", image: "/original" },
    visual_files: [{ __typename: "ImageFile", width: 640, height: 480 }],
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  const session = controller.getSession();
  if (!session) throw new Error("Session did not open");
  await act(async () => {
    session.dispatch({
      type: "measure-canvas",
      width: 1000,
      height: 300,
      source: "layout",
    });
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  await act(async () => {
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "touch",
      x: 0,
      y: 0,
    });
    time = 300;
    session.handleInput({
      type: "pointermove",
      pointerId: 1,
      pointerType: "touch",
      x: 0,
      y: window.innerHeight / 4,
    });
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  });
  const style = (selector: string) =>
    document.querySelector<HTMLElement>(selector)?.style;
  expect(style(".glide-main-canvas")?.transform).toBe(
    `translate3d(0px, ${window.innerHeight / 4}px, 0) scale(${reduced ? 1 : 0.875})`,
  );
  expect(style(".glide-viewer-backdrop")?.opacity).toBe("0.75");
  expect(style(".glide-top-toolbar-wrapper")?.transform).toBe(
    "translate3d(0px, -2.5px, 0)",
  );
  expect(style(".glide-nav-left")?.transform).toBe(
    "translate3d(-2.5px, 0px, 0)",
  );
  expect(style(".glide-nav-right")?.transform).toBe(
    "translate3d(2.5px, 0px, 0)",
  );
  expect(style(".glide-filmstrip")?.transform).toBe(
    "translate3d(0px, 2.5px, 0)",
  );
  for (const selector of [
    ".glide-main-canvas",
    ".glide-information-panel",
    ".glide-top-toolbar-wrapper",
    ".glide-nav-left",
    ".glide-nav-right",
    ".glide-filmstrip",
  ])
    expect(style(selector)?.opacity).toBe("0.75");
  if (!reduced) {
    const previousCss = Object.getOwnPropertyDescriptor(window, "CSS");
    const previousTimeline = Object.getOwnPropertyDescriptor(
      document,
      "timeline",
    );
    const previousAnimate = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );
    const effects: Array<{
      startTime: number | null;
      currentTime: number;
      onfinish: (() => void) | null;
      oncancel: (() => void) | null;
      cancel(): void;
    }> = [];
    Object.defineProperty(window, "CSS", {
      configurable: true,
      value: { supports: () => true },
    });
    Object.defineProperty(document, "timeline", {
      configurable: true,
      value: { currentTime: 1234 },
    });
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value(_frames: Keyframe[], timing: KeyframeAnimationOptions) {
        expect(timing.easing?.startsWith("linear(")).toBe(true);
        const animation = {
          startTime: null,
          currentTime: 0,
          onfinish: null,
          oncancel: null,
          cancel() {},
        };
        effects.push(animation);
        return animation;
      },
    });
    try {
      await act(async () => {
        time = 500;
        session.handleInput({
          type: "pointerup",
          pointerId: 1,
          pointerType: "touch",
          x: 0,
          y: window.innerHeight / 4,
        });
      });
      expect(effects).toHaveLength(7);
      expect(effects.map((effect) => effect.startTime)).toEqual([
        1234, 1234, 1234, 1234, 1234, 1234, 1234,
      ]);
      await act(async () => effects[0]?.onfinish?.());
      expect(style(".glide-main-canvas")?.transform).toBe("");
      expect(style(".glide-top-toolbar-wrapper")?.opacity).toBe("");
      await act(async () => session.close("button"));
      expect(session.getSnapshot().status).toBe("closing");
      await act(async () => effects[7]?.oncancel?.());
      expect(session.getSnapshot().status).toBe("closed");
    } finally {
      if (previousCss) Object.defineProperty(window, "CSS", previousCss);
      else Reflect.deleteProperty(window, "CSS");
      if (previousTimeline)
        Object.defineProperty(document, "timeline", previousTimeline);
      else Reflect.deleteProperty(document, "timeline");
      if (previousAnimate)
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          previousAnimate,
        );
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  }
  await act(async () => session.close("unmount"));
});

it.each([
  ["zh-CN", "播放视频", "视频加载失败，点击重试", "暂不支持此视频格式"],
  ["zh-TW", "播放影片", "影片載入失敗，點擊重試", "暫不支援此影片格式"],
  [
    "fr-FR",
    "Play video",
    "Video loading failed. Click to retry.",
    "This video format is not supported.",
  ],
])("offers real video play and retry actions with a noninteractive unsupported message for %s", async (locale, play, failed, unsupported) => {
  const host = createHost(locale);
  let report: ((event: VideoEvent) => void) | undefined;
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    video: {
      create(_url, next) {
        report = next;
        return { mount() {}, play: async () => {}, release() {} };
      },
    },
  });
  const page = hostPage(host, "video-ui", undefined, {
    paths: { image: "/original.mp4" },
    visual_files: [
      { __typename: "VideoFile", width: 640, height: 360, video_codec: "h264" },
    ],
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  const playButton =
    document.querySelector<HTMLButtonElement>(".glide-video-play");
  expect(playButton?.getAttribute("aria-label")).toBe(play);
  const session = controller.getSession();
  if (!session) throw new Error("Viewer session did not open");
  await act(async () => {
    session.dispatch({
      type: "measure-canvas",
      width: 800,
      height: 600,
      source: "layout",
    });
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "mouse",
      x: 0,
      y: 0,
    });
    session.handleInput({
      type: "pointermove",
      pointerId: 1,
      pointerType: "mouse",
      x: 20,
      y: 0,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "mouse",
      x: 20,
      y: 0,
    });
    playButton?.click();
  });
  expect(session.getSnapshot().media.video.active).toBe(false);
  await act(async () => {
    playButton?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  await act(async () => playButton?.click());
  expect(controller.getSession()?.getSnapshot().media.video.active).toBe(true);
  expect(document.querySelector(".glide-video-play")).toBeNull();
  await act(async () => report?.({ type: "error", unsupported: false }));
  const retry = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((node) => node.textContent === failed);
  expect(retry).toBeDefined();
  await act(async () => retry?.click());
  expect(controller.getSession()?.getSnapshot().media.video.active).toBe(true);
  await act(async () => report?.({ type: "error", unsupported: true }));
  expect(
    document.querySelector(".glide-media-feedback")?.textContent,
  ).toContain(unsupported);
  expect(
    [...document.querySelectorAll("button")].some(
      (node) => node.textContent === unsupported,
    ),
  ).toBe(false);
  await act(async () => controller.getSession()?.close("unmount"));
});

function makeFilter(): HostFilterModel {
  return {
    currentPage: 2,
    itemsPerPage: 25,
    makeFindFilter: () => ({
      q: "portrait",
      page: 2,
      per_page: 25,
      sort: "random_12345",
      direction: "DESC",
    }),
    makeFilter: () => ({ organized: true }),
  };
}

function createHost(locale = "zh-CN") {
  const patches = new Map<string, HostPatch[]>();
  const notices: string[] = [];
  const api: StashPluginApi = {
    React,
    ReactDOM: { createPortal: ReactDOM.createPortal },
    libraries: { Intl: { useIntl: () => ({ locale }) } },
    hooks: {
      useToast: () => ({
        toast: ({ content }) => {
          notices.push(content);
        },
      }),
    },
    components: {},
    Event: new EventTarget(),
    patch: {
      instead(name, patch) {
        patches.set(name, [...(patches.get(name) ?? []), patch]);
      },
    },
  };
  function patched<P>(
    name: string,
    original: (props: P) => React.ReactNode,
  ): React.FC<P> {
    const component: React.FC<P> = (props) => {
      const chain = patches.get(name) ?? [];
      const run = (index: number, args: unknown[]): React.ReactNode => {
        const patch = chain[index];
        return patch
          ? Reflect.apply(patch, undefined, [
              ...args,
              (...forwarded: unknown[]) => run(index + 1, forwarded),
            ])
          : original(args[0] as P);
      };
      return run(0, [props, undefined]);
    };
    if (api.components) api.components[name] = component;
    return component;
  }
  return { api, patched, notices };
}

function chapterPage(host: ReturnType<typeof createHost>) {
  const native = vi.fn();
  let captured: (() => void) | undefined;
  let count = 323;
  let id = "10";
  function ChapterPanel(props: {
    gallery: { chapters: { id: string; image_index: number }[] };
    onClickChapter(index: number): void;
  }) {
    captured = () => props.onClickChapter(86);
    return (
      <button
        data-chapter
        type="button"
        onClick={() => props.onClickChapter(86)}
      >
        Chapter
      </button>
    );
  }
  function Page(props: {
    gallery: {
      id: string;
      image_count: number;
      chapters: { id: string; image_index: number }[];
    };
  }) {
    return (
      <div data-filter="unrelated-search">
        <ChapterPanel gallery={props.gallery} onClickChapter={native} />
      </div>
    );
  }
  function Loader() {
    return (
      <Page
        gallery={{
          id,
          image_count: count,
          chapters: [{ id: "13", image_index: 86 }],
        }}
      />
    );
  }
  function Route(props: { component: React.ElementType; path: string }) {
    const Component = props.component;
    return <Component />;
  }
  function Routes() {
    return <Route path="/galleries/:id/:tab?" component={Loader} />;
  }
  Object.assign(host.api, {
    loadableComponents: { Galleries: async () => ({ default: Routes }) },
  });
  const App = host.patched<{ children: React.ReactNode }>(
    "App",
    ({ children }) => <>{children}</>,
  );
  return {
    native,
    callback: () => captured,
    element: () => (
      <App>
        <React.Suspense fallback={null}>
          <Route path="/galleries" component={Routes} />
        </React.Suspense>
      </App>
    ),
    count(value: number) {
      count = value;
    },
    id(value: string) {
      id = value;
    },
  };
}

function sceneGalleryPage(
  host: ReturnType<typeof createHost>,
  size = 1601,
  index = 1255,
) {
  const native = vi.fn();
  let captured: (() => void) | undefined;
  let sceneId = "1";
  let galleries = [{ id: "15" }];
  let photos = Array.from({ length: size }, (_, at) => ({
    key: `photo-${at}`,
    src: `/thumb-${at}`,
    width: 640,
    height: 480,
  }));
  function PhotoGrid(props: {
    photos: typeof photos;
    onClick(event: unknown, value: { index: number }): void;
  }) {
    captured = () => props.onClick(new MouseEvent("click"), { index });
    return (
      <button
        data-scene-photo
        type="button"
        onClick={(event) => props.onClick(event, { index })}
      >
        Photo
      </button>
    );
  }
  function GalleryViewer(_props: { galleryId: string }) {
    return (
      <div className="gallery">
        <PhotoGrid photos={photos} onClick={native} />
      </div>
    );
  }
  Object.assign(host.api, {
    loadableComponents: {
      GalleryViewer: async () => ({ default: GalleryViewer }),
    },
  });
  const Tab = host.patched<{
    scene: { id: string; galleries: typeof galleries };
    children: React.ReactNode;
  }>("ScenePage.TabContent", (props) => <>{props.children}</>);
  const App = host.patched<{ children: React.ReactNode }>("App", (props) => (
    <>{props.children}</>
  ));
  return {
    native,
    callback: () => captured,
    element: () => (
      <App>
        <React.Suspense fallback={null}>
          <Tab scene={{ id: sceneId, galleries }}>
            <a data-scene-card href="/galleries/15">
              Gallery
            </a>
            <GalleryViewer galleryId="15" />
          </Tab>
        </React.Suspense>
      </App>
    ),
    scene(value: string) {
      sceneId = value;
    },
    galleries(value: typeof galleries) {
      galleries = value;
    },
    reorder() {
      photos = photos.map((photo, at) =>
        at === 0 ? { ...photo, key: "replacement" } : photo,
      );
    },
  };
}

it.each([
  "chapter",
  "scene",
])("ignores a late %s host callback after the source has unmounted", async (kind) => {
  const host = createHost("en");
  const page =
    kind === "chapter" ? chapterPage(host) : sceneGalleryPage(host, 40, 12);
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: () => new Promise(() => {}), image: async () => null },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  const callback = page.callback();
  expect(callback).toBeTypeOf("function");
  await act(async () => root?.render(null));
  await act(async () => callback?.());
  expect(controller.getSession()).toBeNull();
  expect(page.native).not.toHaveBeenCalled();
});

it.each([
  "chapter",
  "scene",
])("keeps %s request ownership across close, reopen, late results and retry", async (kind) => {
  const host = createHost("en");
  const page =
    kind === "chapter" ? chapterPage(host) : sceneGalleryPage(host, 140, 85);
  const requests: Array<{
    signal: AbortSignal;
    resolve(value: { totalCount: number; images: ViewerImage[] }): void;
    reject(error: Error): void;
  }> = [];
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: (_variables, signal) =>
        new Promise((resolve, reject) =>
          requests.push({ signal, resolve, reject }),
        ),
      image: async () => null,
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () => page.callback()?.());
  const first = controller.getSession();
  await act(async () => first?.close("button"));
  expect(requests[0]?.signal.aborted).toBe(true);
  await act(async () => page.callback()?.());
  const second = controller.getSession();
  expect(second).not.toBe(first);
  await act(async () =>
    requests[0]?.resolve({
      totalCount: 1,
      images: [{ id: "late", paths: { thumbnail: null } }],
    }),
  );
  expect(second?.getSnapshot().position).toBe(86);
  await act(async () => requests[1]?.reject(new Error("Page unavailable")));
  expect(second?.getSnapshot().initialLoadFailed).toBe(true);
  expect(page.native).not.toHaveBeenCalled();
  await act(async () =>
    second?.dispatch({ type: "retry-data", source: "button" }),
  );
  await act(async () =>
    requests[2]?.resolve({
      totalCount: 140,
      images: Array.from({ length: 50 }, (_, at) => ({
        id: `valid-${51 + at}`,
        paths: { thumbnail: null },
      })),
    }),
  );
  expect(second?.getSnapshot()).toMatchObject({
    position: 86,
    image: { id: "valid-86" },
    initialLoadFailed: false,
  });
});

it.each([
  { galleries: [] },
  { galleries: [{ id: "15" }, { id: "7" }] },
])("retains the native scene operation outside an exactly single gallery: %j", async ({
  galleries,
}) => {
  const host = createHost("en");
  const page = sceneGalleryPage(host, 40, 12);
  page.galleries(galleries);
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: () => new Promise(() => {}), image: async () => null },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () => page.callback()?.());
  expect(controller.getSession()).toBeNull();
  expect(page.native).toHaveBeenCalledTimes(1);
});

it("opens a scene photo from a bounded continuous seed and accepts the independently ordered target page", async () => {
  const host = createHost("en");
  const page = sceneGalleryPage(host);
  const pending: Array<{
    variables: import("../src/viewer/session").EntrySnapshot["variables"];
    resolve(value: { totalCount: number; images: ViewerImage[] }): void;
  }> = [];
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: (variables) =>
        new Promise((resolve) => pending.push({ variables, resolve })),
      image: async () => null,
    },
  });
  const open = vi.spyOn(controller, "open");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  expect(
    document.querySelector("[data-scene-card]")?.getAttribute("href"),
  ).toBe("/galleries/15");
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-scene-photo]")?.click(),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1256,
    image: { id: "photo-1255", paths: { thumbnail: "/thumb-1255" } },
    entry: {
      intent: "scene-image",
      source: { kind: "scene_gallery", entityId: "1", galleryId: "15" },
    },
  });
  const seed = open.mock.calls[0]?.[0];
  expect(seed?.images.length).toBeLessThanOrEqual(1000);
  expect(seed?.images.some((image) => image.id === "photo-1255")).toBe(true);
  expect(
    controller.getSession()?.getSnapshot().resources.cachedRecords,
  ).toBeLessThanOrEqual(1000);
  expect(pending[0]?.variables).toEqual({
    filter: { page: 26, per_page: 50, sort: "path", direction: "ASC" },
    image_filter: { galleries: { value: ["15"], modifier: "INCLUDES" } },
  });
  await act(async () =>
    pending[0]?.resolve({
      totalCount: 1601,
      images: Array.from({ length: 50 }, (_, at) => ({
        id: `effective-${1251 + at}`,
        paths: { thumbnail: null },
      })),
    }),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1256,
    image: { id: "effective-1256" },
    dataStatus: "ready",
  });
  await act(async () =>
    controller.getSession()?.dispatch({ type: "next", source: "button" }),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1257,
    image: { id: "effective-1257" },
  });
  expect(page.native).not.toHaveBeenCalled();
  const session = controller.getSession();
  page.reorder();
  await act(async () => root?.render(page.element()));
  expect(session?.getSnapshot().refreshing).toBe(true);
  page.scene("2");
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBeNull();
});

it("opens a chapter at its one-based index in the complete gallery and closes with its page", async () => {
  const host = createHost("en");
  const page = chapterPage(host);
  const request = vi.fn(
    async (
      _variables: import("../src/viewer/session").EntrySnapshot["variables"],
    ) => new Promise<never>(() => {}),
  );
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: request, image: async () => null },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-chapter]")?.click(),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 86,
    entry: {
      intent: "chapter",
      source: { kind: "gallery_chapter", galleryId: "10", chapterId: "13" },
    },
  });
  expect(request.mock.calls[0]?.[0]).toEqual({
    filter: { page: 2, per_page: 50, sort: "path", direction: "ASC" },
    image_filter: { galleries: { value: ["10"], modifier: "INCLUDES" } },
  });
  expect(page.native).not.toHaveBeenCalled();
  const session = controller.getSession();
  page.count(324);
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().refreshing).toBe(true);
  page.id("15");
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBeNull();
});

function hostPage(
  host: ReturnType<typeof createHost>,
  id = "images-1",
  filterHook?: (filter: HostFilterModel) => HostFilterModel,
  media?: Partial<ViewerImage>,
) {
  let previews = 0;
  const filter = makeFilter();
  const images = [
    { id, title: id, paths: { thumbnail: `/${id}.jpg` }, ...media },
  ];
  const Card = host.patched<{
    image: (typeof images)[number];
    onPreview?: React.MouseEventHandler;
  }>("ImageCard", (props) => (
    <button data-image={props.image.id} type="button" onClick={props.onPreview}>
      Preview {id}
    </button>
  ));
  const List = host.patched<{
    filter: HostFilterModel;
    images: typeof images;
    totalCount: number;
  }>("ImageList", () => (
    <Card
      image={images[0] as (typeof images)[number]}
      onPreview={(event) => {
        previews += 1;
        event.preventDefault();
      }}
    />
  ));
  const Filtered = host.patched<{
    view: string;
    filterHook?: typeof filterHook;
  }>("FilteredImageList", (props) => {
    useMemo(() => props.filterHook?.(filter), [props.filterHook]);
    return <List filter={filter} images={images} totalCount={72} />;
  });
  return {
    element: <Filtered view="images" filterHook={filterHook} />,
    previews: () => previews,
  };
}

it.each([
  "grid",
  "wall",
])("opens root %s through the list callback under a stable App owner and refreshes only observed changes", async (mode) => {
  const host = createHost("en");
  const pages: Array<{
    resolve(value: {
      totalCount: number;
      images: readonly ViewerImage[];
    }): void;
  }> = [];
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: () => new Promise((resolve) => pages.push({ resolve })),
      image: async () => null,
    },
  });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => <>{children}</>,
  );
  const native = vi.fn();
  let filter = makeFilter();
  let display = mode;
  let images: ViewerImage[] = [
    { id: "root-first", paths: { thumbnail: null } },
  ];
  function Grid(props: {
    images: readonly ViewerImage[];
    onPreview(index: number, event: React.MouseEvent): void;
  }) {
    return (
      <button
        type="button"
        data-root
        onClick={(event) => props.onPreview(0, event)}
      >
        Preview
      </button>
    );
  }
  function Wall(props: {
    images: readonly ViewerImage[];
    handleImageOpen(index: number): void;
  }) {
    return (
      <button type="button" data-root onClick={() => props.handleImageOpen(0)}>
        Preview
      </button>
    );
  }
  const List = host.patched<import("../src/host/stash/types").ImageListProps>(
    "ImageList",
    (props) =>
      display === "grid" ? (
        <Grid images={props.images} onPreview={native} />
      ) : (
        <Wall images={props.images} handleImageOpen={native} />
      ),
  );
  const Filtered = host.patched<{ view: string }>("FilteredImageList", () => (
    <List filter={filter} images={images} totalCount={72} />
  ));
  const page = (visible = true) => (
    <App>{visible ? <Filtered view="images" /> : null}</App>
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page()));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-root]")?.click(),
  );
  const session = controller.getSession();
  expect(session?.getSnapshot()).toMatchObject({
    image: { id: "root-first" },
    entry: { intent: mode === "grid" ? "image-preview" : "image-wall" },
    position: 26,
  });
  expect(document.querySelector(".glide-image-viewer")).not.toBeNull();
  expect(native).not.toHaveBeenCalled();
  images = [...images];
  await act(async () => root?.render(page()));
  expect(pages).toHaveLength(0);
  const initialFilter = filter;
  filter = {
    ...makeFilter(),
    currentPage: 3,
    makeFindFilter: () => ({ ...makeFilter().makeFindFilter(), page: 3 }),
  };
  images = [{ id: "next-host-page", paths: { thumbnail: null } }];
  await act(async () => root?.render(page()));
  display = display === "grid" ? "wall" : "grid";
  await act(async () => root?.render(page()));
  expect(pages).toHaveLength(0);
  filter = initialFilter;
  images = [{ id: "root-first", paths: { thumbnail: null } }];
  await act(async () => root?.render(page()));
  expect(pages).toHaveLength(0);
  images = [{ id: "changed", paths: { thumbnail: null } }];
  await act(async () => root?.render(page()));
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().refreshing).toBe(true);
  expect(
    document.querySelector<HTMLButtonElement>(".glide-nav-right")?.disabled,
  ).toBe(true);
  expect(
    document.querySelector<HTMLButtonElement>(".glide-counter")?.disabled,
  ).toBe(true);
  expect(
    document.querySelector(".glide-media-feedback")?.textContent,
  ).toContain("Loading image data");
  expect(pages).toHaveLength(1);
  images = [...images];
  await act(async () => root?.render(page()));
  expect(pages).toHaveLength(1);
  filter = {
    ...makeFilter(),
    searchTerm: "changed",
    makeFindFilter: () => ({ ...makeFilter().makeFindFilter(), q: "changed" }),
  };
  await act(async () => root?.render(page()));
  expect(pages).toHaveLength(2);
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().entry.variables.filter.q).toBe("changed");
  await act(async () => root?.render(page(false)));
  expect(controller.getSession()).toBeNull();
  expect(document.querySelector(".glide-image-viewer")).toBeNull();
});

it.each([
  "grid",
  "wall",
])("opens a merged %s list from a cloned earlier page and ignores pure extensions", async (mode) => {
  const host = createHost("en");
  const native = vi.fn();
  const results = Array.from({ length: 1500 }, (_, i) => ({
    id: String(i + 1),
    paths: { thumbnail: null },
  }));
  // The host is on page 4. The rendered list starts at page 3 and one
  // duplicate has been removed ahead of the selected image.
  let images = results.slice(51, 1151);
  let first = 3;
  const filter = (page: number) => ({
    ...makeFilter(),
    currentPage: page,
    makeFindFilter: () => ({ ...makeFilter().makeFindFilter(), page }),
  });
  const requests: number[] = [];
  let offline = true;
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: async ({ filter }) => {
        requests.push(filter.page);
        if (offline) throw new Error("Offline");
        const start = (filter.page - 1) * filter.per_page;
        return {
          totalCount: results.length,
          images: results.slice(start, start + filter.per_page),
        };
      },
      image: async () => null,
    },
  });
  const App = host.patched<{ children: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  function Content(props: {
    images: readonly ViewerImage[];
    onPreview?: (index: number, event: React.MouseEvent) => void;
    handleImageOpen?: (index: number) => void;
  }) {
    return (
      <button
        data-merged
        type="button"
        onClick={(event) => {
          props.onPreview?.(1074, event);
          props.handleImageOpen?.(1074);
        }}
      >
        Open
      </button>
    );
  }
  const List = host.patched<import("../src/host/stash/types").ImageListProps>(
    "ImageList",
    (props) => (
      <Content
        images={props.images}
        {...(mode === "grid"
          ? { onPreview: native }
          : { handleImageOpen: native })}
      />
    ),
  );
  // Simulate a before patch replacing the filter after FilteredImageList rendered.
  const before = List;
  const Wrapped = (props: React.ComponentProps<typeof List>) =>
    React.createElement(before, { ...props, filter: filter(first) });
  if (host.api.components) host.api.components.ImageList = Wrapped;
  const Filtered = host.patched<{ view: string }>("FilteredImageList", () => (
    <Wrapped images={images} totalCount={1500} filter={filter(4)} />
  ));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = () =>
    act(async () =>
      root?.render(
        <App>
          <Filtered view="images" />
        </App>,
      ),
    );
  await render();
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-merged]")?.click(),
  );
  const session = controller.getSession();
  expect(native).not.toHaveBeenCalled();
  expect(session?.getSnapshot()).toMatchObject({
    position: 1125,
    image: { id: "1126" },
  });
  const retry = document.querySelector<HTMLButtonElement>(
    ".glide-position-retry",
  );
  expect(retry?.textContent).toBe(
    "Glide couldn’t find this image’s position in the list. Click to retry.",
  );
  expect(session?.dispatch({ type: "next", source: "button" })).toBe("ignored");
  offline = false;
  requests.length = 0;
  await act(async () => retry?.click());
  expect(requests).toEqual([45, 44, 46]);
  expect(session?.getSnapshot()).toMatchObject({
    position: 1126,
    image: { id: "1126" },
    totalCount: 1500,
  });
  expect(document.querySelector(".glide-position-retry")).toBeNull();
  images = [...images, ...results.slice(1151, 1176)];
  await render();
  first = 2;
  images = [...results.slice(26, 51), ...images];
  await render();
  expect(session?.getSnapshot().collectionVersion).toBe(1);
  images = [...images];
  images[100] = { id: "replacement", paths: { thumbnail: null } };
  await render();
  expect(session?.getSnapshot().collectionVersion).toBe(2);
});

it.each([
  ["random", "Random sorting may change the image order"],
  ["duplicate", "Glide couldn’t find this image’s position in the list"],
  ["scope", "Some information about this image list is missing"],
])("explains a %s fallback once even when the wall emits two clicks", async (reason, message) => {
  const host = createHost("en");
  const native = vi.fn();
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 0, images: [] }),
      image: async () => null,
    },
  });
  const filter = makeFilter();
  const images = Array.from({ length: 30 }, (_, i) => ({
    id: String(reason === "duplicate" ? 1 : i + 1),
    paths: { thumbnail: null },
  }));
  const App = host.patched<{ children: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  function Wall(props: {
    images: readonly ViewerImage[];
    handleImageOpen(index: number): void;
  }) {
    return (
      <button
        data-wall
        type="button"
        onClick={() => {
          props.handleImageOpen(0);
          props.handleImageOpen(0);
        }}
      >
        Preview
      </button>
    );
  }
  const List = host.patched<import("../src/host/stash/types").ImageListProps>(
    "ImageList",
    (props) => <Wall images={props.images} handleImageOpen={native} />,
  );
  const Wrapped = (props: React.ComponentProps<typeof List>) => (
    <List
      {...props}
      filter={
        reason === "scope"
          ? { ...props.filter, makeFilter: () => ({ organized: false }) }
          : props.filter
      }
    />
  );
  if (host.api.components) host.api.components.ImageList = Wrapped;
  const Filtered = host.patched<{ view: string }>("FilteredImageList", () => (
    <Wrapped
      images={images}
      filter={
        reason === "random"
          ? {
              ...filter,
              makeFindFilter: () => ({
                ...filter.makeFindFilter(),
                sort: "random_-1",
              }),
            }
          : filter
      }
      totalCount={120}
    />
  ));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      <App>
        <Filtered view="images" />
      </App>,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-wall]")?.click(),
  );
  expect(controller.getSession()).toBeNull();
  expect(native).toHaveBeenCalledTimes(1);
  expect(host.notices).toEqual([
    `${message}. Using Stash’s default image viewer.`,
  ]);
});

it("preserves exactly one native preview when the root list structure cannot be verified", async () => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, { acquire: () => () => {} });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = hostPage(host);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(<App>{page.element}</App>));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  expect(page.previews()).toBe(1);
  expect(controller.getSession()).toBeNull();
});

it.each([
  "studio",
  "tag",
  "gallery_add",
] as const)("preserves the complete effective %s constraints across independent pages and collection refresh", async (kind) => {
  const host = createHost("en");
  const requests: import("../src/viewer/session").EntrySnapshot["variables"][] =
    [];
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: async (variables) => {
        requests.push(variables);
        return {
          totalCount: 1200,
          images: Array.from({ length: 50 }, (_, index) => ({
            id: `page-${variables.filter.page}-${index}`,
            paths: { thumbnail: null },
          })),
        };
      },
      image: async () => null,
    },
  });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = entityPage(host, kind);
  const extra = {
    AND: { rating100: { value: 50, modifier: "GREATER_THAN" } },
    OR: {
      organized: false,
      NOT: { o_counter: { value: 0, modifier: "EQUALS" } },
    },
  };
  page.filter({
    ...makeFilter(),
    makeFilter: () => ({ organized: true, ...extra }),
  });
  page.constraint(
    kind === "gallery_add"
      ? { value: ["19", "additional-exclusion"] }
      : kind === "tag"
        ? { value: ["7", "additional-tag"], excludes: ["8"], depth: 2 }
        : { excludes: ["5"], depth: 2 },
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = () => root?.render(<App>{page.element()}</App>);
  await act(async () => render());
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
  );
  const session = controller.getSession();
  expect(session).not.toBeNull();
  const initial = session?.getSnapshot().entry.variables.image_filter;
  expect(initial).toMatchObject(extra);
  expect(session?.getSnapshot().entry.source?.galleryId).toBeUndefined();
  await act(async () =>
    session?.dispatch({ type: "jump", position: 151, source: "position" }),
  );
  expect(
    requests.some(
      (request) => request.filter.page === 4 && request.filter.per_page === 50,
    ),
  ).toBe(true);
  expect(
    requests.every(
      (request) =>
        JSON.stringify(request.image_filter) === JSON.stringify(initial),
    ),
  ).toBe(true);
  const beforeRefresh = requests.length;
  page.constraint(
    kind === "gallery_add"
      ? { value: ["19", "changed-exclusion"] }
      : { depth: 0 },
  );
  await act(async () => render());
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot()).toMatchObject({
    position: 151,
    refreshing: false,
  });
  expect(requests.slice(beforeRefresh)).toContainEqual(
    expect.objectContaining({
      filter: expect.objectContaining({
        page: 4,
        per_page: 50,
        sort: "random_12345",
        direction: "DESC",
        q: "portrait",
      }),
      image_filter: expect.objectContaining({
        ...extra,
        [kind === "gallery_add"
          ? "galleries"
          : kind === "studio"
            ? "studios"
            : "tags"]: expect.objectContaining(
          kind === "gallery_add"
            ? { value: ["19", "changed-exclusion"], modifier: "EXCLUDES" }
            : { depth: 0 },
        ),
      }),
    }),
  );
});

it("disables position controls when a known-count initial request fails", async () => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: async () => {
        throw new Error("Offline");
      },
      image: async () => null,
    },
  });
  const App = host.patched("App", () => null);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(<App />));
  await act(async () =>
    controller.open(
      {
        listId: "initial",
        generation: 1,
        kind: "images",
        targetPosition: 26,
        totalCount: 72,
        images: [],
        variables: { filter: { page: 2, per_page: 25 }, image_filter: {} },
      },
      "",
    ),
  );
  expect(controller.getSession()?.getSnapshot().initialLoadFailed).toBe(true);
  expect(
    document.querySelector<HTMLButtonElement>(".glide-counter")?.disabled,
  ).toBe(true);
  expect(
    document.querySelector<HTMLButtonElement>(".glide-nav-right")?.disabled,
  ).toBe(true);
  expect(document.querySelector(".glide-image-controls")).toBeNull();
});

describe("host entry", () => {
  it("changes the fullscreen button only after native confirmation and keeps a foreign fullscreen owner when closing", async () => {
    const host = createHost();
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const page = hostPage(host);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    const viewer = document.querySelector<HTMLDivElement>(
      ".glide-image-viewer",
    );
    if (!viewer) throw new Error("Viewer did not render");
    const previousEnabled = Object.getOwnPropertyDescriptor(
      document,
      "fullscreenEnabled",
    );
    const previousElement = Object.getOwnPropertyDescriptor(
      document,
      "fullscreenElement",
    );
    let element: Element | null = null;
    Object.defineProperty(document, "fullscreenEnabled", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => element,
    });
    Object.defineProperty(viewer, "requestFullscreen", {
      configurable: true,
      value: async () => {},
    });
    try {
      const button = document.querySelector<HTMLButtonElement>(
        ".glide-fullscreen-btn",
      );
      await act(async () => button?.click());
      expect(button?.getAttribute("aria-pressed")).toBe("false");
      await act(async () => {
        element = viewer;
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(button?.getAttribute("aria-pressed")).toBe("true");
      expect(button?.getAttribute("aria-label")).toBe("退出全屏 (F)");
      const foreign = document.createElement("div");
      await act(async () => {
        element = foreign;
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      expect(button?.getAttribute("aria-pressed")).toBe("false");
      await act(async () => controller.getSession()?.close("unmount"));
      expect(element).toBe(foreign);
    } finally {
      if (previousEnabled)
        Object.defineProperty(document, "fullscreenEnabled", previousEnabled);
      else Reflect.deleteProperty(document, "fullscreenEnabled");
      if (previousElement)
        Object.defineProperty(document, "fullscreenElement", previousElement);
      else Reflect.deleteProperty(document, "fullscreenElement");
    }
  });

  it.each([
    [
      "zh-CN",
      "全屏 (F)",
      "全屏不可用",
      "当前浏览器不支持全屏显示",
      "更多选项",
      "下载原文件",
    ],
    [
      "zh-TW",
      "全螢幕 (F)",
      "無法使用全螢幕",
      "目前的瀏覽器不支援全螢幕顯示",
      "更多選項",
      "下載原始檔案",
    ],
    [
      "fr-FR",
      "Fullscreen (F)",
      "Fullscreen unavailable",
      "Your browser doesn’t support fullscreen.",
      "More options",
      "Download original file",
    ],
  ])("keeps fullscreen actionable and restores operation focus after a localized failure dialog for %s", async (locale, fullscreen, title, reason, menu, download) => {
    const host = createHost(locale);
    const downloads: string[] = [];
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
      download: (file) => {
        downloads.push(file.url);
      },
    });
    const page = hostPage(host, "native-actions", undefined, {
      paths: { image: "/image/native-actions/image" },
      visual_files: [
        {
          __typename: "ImageFile",
          id: "main",
          basename: "original.png",
          width: 640,
          height: 480,
        },
      ],
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    const button = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) => node.getAttribute("aria-label") === label,
      );
    const action = button(fullscreen);
    expect(action).toBeDefined();
    expect(action?.disabled).toBe(false);
    action?.focus();
    const before = controller.getSession()?.getSnapshot();
    await act(async () => action?.click());
    const dialog = document.querySelector<HTMLDialogElement>(
      ".glide-browser-dialog",
    );
    expect(dialog?.textContent).toContain(title);
    expect(dialog?.textContent).toContain(reason);
    await act(async () =>
      dialog?.querySelector<HTMLButtonElement>("button")?.click(),
    );
    expect(document.querySelector(".glide-browser-dialog")).toBeNull();
    expect(document.activeElement).toBe(action);
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      image: before?.image,
      view: before?.view,
      informationOpen: before?.informationOpen,
    });
    await act(async () => button(menu)?.click());
    await act(async () => button(download)?.click());
    expect(downloads).toEqual(["/image/native-actions/image"]);
    expect(document.querySelector(".glide-browser-dialog")).toBeNull();
    await act(async () => controller.getSession()?.close("unmount"));
  });

  it.each([
    [
      "zh-CN",
      "放大 10%",
      "重置缩放倍率",
      "更多选项",
      "浏览方式",
      "适应高度",
      "旋转",
      "顺时针旋转 90°",
    ],
    [
      "zh-TW",
      "放大 10%",
      "重設縮放倍率",
      "更多選項",
      "瀏覽方式",
      "適應高度",
      "旋轉",
      "順時針旋轉 90°",
    ],
    [
      "de-DE",
      "Zoom in 10%",
      "Reset zoom",
      "More options",
      "View mode",
      "Fit to height",
      "Rotation",
      "Rotate 90° right",
    ],
  ])("connects real image controls and menu actions with selected feedback for %s", async (locale, zoomIn, reset, menu, mode, fitHeight, rotation, right) => {
    const host = createHost(locale);
    const controller = installImageViewer(host.api, {
      viewport: () => ({ width: 1280, height: 800 }),
      acquire: () => () => {},
      thumbnail: {
        request: async () => new Response(new Uint8Array([1])),
        decode: async () => ({
          url: "data:ready",
          width: 120,
          height: 80,
          release() {},
        }),
      },
    });
    const page = hostPage(host, "zoom", undefined, {
      paths: { thumbnail: "/thumb", image: "/original" },
      visual_files: [
        { __typename: "ImageFile", id: "file", width: 640, height: 480 },
      ],
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    await act(async () =>
      controller.getSession()?.dispatch({
        type: "measure-canvas",
        source: "layout",
        width: 320,
        height: 240,
      }),
    );
    const button = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) => node.getAttribute("aria-label") === label,
      );
    expect(button(reset)?.textContent).toBe("50%");
    await act(async () => button(zoomIn)?.click());
    expect(button(reset)?.textContent).toBe("60%");
    expect(document.querySelector(".glide-action-indicator")?.textContent).toBe(
      "60%",
    );
    expect(
      document.querySelector<HTMLImageElement>(".glide-main-media")?.style
        .transform,
    ).toContain("scale(0.6)");
    await act(async () => button(menu)?.click());
    await act(async () => button(mode)?.click());
    const heightChoice = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".glide-menu-panel button",
      ),
    ].find((node) => node.getAttribute("aria-label") === fitHeight);
    await act(async () => heightChoice?.click());
    expect(heightChoice?.getAttribute("aria-checked")).toBe("true");
    expect(controller.getSession()?.getSnapshot().view.mode).toBe("fit-height");
    await act(async () => button(rotation)?.click());
    const rotationChoice = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".glide-menu-panel button",
      ),
    ].find((node) => node.getAttribute("aria-label") === right);
    await act(async () => rotationChoice?.click());
    await act(async () => rotationChoice?.click());
    expect(controller.getSession()?.getSnapshot().view.rotation).toBe(90);
    expect(rotationChoice?.getAttribute("aria-checked")).toBe("true");
    await act(async () => controller.getSession()?.close("unmount"));
  });

  it.each([
    ["zh-CN", "图片加载失败，点击重试", "正在重试…"],
    ["zh-TW", "圖片載入失敗，點擊重試", "正在重試…"],
    ["fr-FR", "Image loading failed. Click to retry.", "Retrying…"],
  ])("offers one working combined media retry for %s outside the image transform", async (locale, failedLabel, retryingLabel) => {
    const host = createHost(locale);
    let failing = true;
    const finishes: Array<() => void> = [];
    const requests: string[] = [];
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
      thumbnail: {
        request: async (url) => {
          requests.push(url);
          if (failing) throw new Error("Network failure");
          await new Promise<void>((resolve) => {
            finishes.push(resolve);
          });
          return new Response(new Uint8Array([1]));
        },
        decode: async () => ({
          url: "data:recovered",
          width: 120,
          height: 80,
          release() {},
        }),
      },
    });
    const page = hostPage(host, "images-1", undefined, {
      paths: { thumbnail: "/thumb", image: "/original" },
      visual_files: [
        { __typename: "ImageFile", id: "file", width: 120, height: 80 },
      ],
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    const retry = document.querySelector<HTMLButtonElement>(
      ".glide-retry-message",
    );
    expect(retry?.textContent).toBe(failedLabel);
    expect(retry?.closest(".glide-main-media")).toBeNull();
    expect(retry?.closest(".glide-main-canvas")).not.toBeNull();
    failing = false;
    await act(async () => retry?.click());
    expect(retry?.disabled).toBe(true);
    expect(retry?.textContent).toBe(retryingLabel);
    expect(
      document.querySelector<HTMLButtonElement>(".glide-close-btn")?.disabled,
    ).toBe(false);
    expect(
      document.querySelector<HTMLButtonElement>(".glide-nav-right")?.disabled,
    ).toBe(false);
    await act(async () => {
      for (const finish of finishes) finish();
    });
    expect(document.querySelector(".glide-retry-message")).toBeNull();
    expect(requests.sort()).toEqual([
      "/original",
      "/original",
      "/thumb",
      "/thumb",
    ]);
    await act(async () => controller.getSession()?.close("button"));
  });

  it.each([
    ["zh-CN", "此图片没有可用文件"],
    ["zh-TW", "此圖片沒有可用檔案"],
    ["es-ES", "No file is available for this image"],
  ])("shows an explanatory no-file placeholder without a retry action for %s", async (locale, label) => {
    const host = createHost(locale);
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const page = hostPage(host, "images-1", undefined, { visual_files: [] });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(document.querySelector(".glide-media-feedback")?.textContent).toBe(
      label,
    );
    expect(document.querySelector(".glide-placeholder")).not.toBeNull();
    expect(document.querySelector(".glide-retry-message")).toBeNull();
    expect(controller.getSession()?.getSnapshot().dataStatus).toBe("ready");
    await act(async () => controller.getSession()?.close("button"));
  });
  it("does not reopen a queued session after its entry unmounts during history cleanup", async () => {
    let completeHistory: (() => void) | undefined;
    const host = createHost();
    const controller = installImageViewer(host.api, {
      acquire: () => () =>
        new Promise<void>((resolve) => {
          completeHistory = resolve;
        }),
    });
    const page = hostPage(host);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    const snapshot = controller.getSession()?.getSnapshot();
    expect(snapshot).toBeDefined();
    await act(async () => controller.getSession()?.close("button"));
    if (snapshot?.image) controller.open(snapshot.entry, snapshot.image.id);
    await act(async () => root?.render(null));
    await act(async () => completeHistory?.());
    expect(controller.getSession()).toBeNull();
    expect(document.querySelector(".glide-image-viewer")).toBeNull();
  });

  it.each([
    ["zh-CN", "下一张", "跳转到图片", "请输入 1–72 的整数"],
    ["zh-TW", "下一張", "跳至圖片", "請輸入 1–72 的整數"],
    [
      "de-DE",
      "Next image",
      "Jump to an image",
      "Enter a whole number from 1–72",
    ],
  ])("offers working navigation and range feedback for %s", async (locale, nextLabel, jumpLabel, invalidMessage) => {
    const host = createHost(locale);
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
      data: {
        page: async () => ({
          totalCount: 72,
          images: Array.from({ length: 50 }, (_, index) => ({
            id: String(index + 1),
            paths: { thumbnail: null },
          })),
        }),
        image: async () => null,
      },
    });
    const page = hostPage(host);
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(document.querySelector(".glide-counter")?.textContent).toContain(
      "26/72",
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(`button[aria-label='${nextLabel}']`)
        ?.click(),
    );
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      position: 27,
      image: { id: "27" },
    });
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(`button[aria-label='${jumpLabel}']`)
        ?.click(),
    );
    expect(document.querySelector(".glide-jump-input")).not.toBeNull();
    const jumpInput =
      document.querySelector<HTMLInputElement>(".glide-jump-input");
    expect(jumpInput?.value).toBe("27");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(jumpInput, "0");
      jumpInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document
        .querySelector<HTMLFormElement>(".glide-jump-panel")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(document.querySelector(".glide-action-indicator")?.textContent).toBe(
      invalidMessage,
    );
    await act(async () => controller.getSession()?.close("button"));
  });

  it("captures a host query made before the list becomes visible without rerunning its filter hook", async () => {
    const host = createHost();
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const filter = makeFilter();
    const images = [{ id: "a", paths: {} }];
    let runs = 0;
    const filterHook = (value: HostFilterModel) => {
      runs += 1;
      return {
        ...value,
        makeFilter: () => ({ galleries: { value: ["gallery-7"] } }),
      };
    };
    const Card = host.patched<{
      image: (typeof images)[number];
      onPreview?: React.MouseEventHandler;
    }>("ImageCard", ({ onPreview }) => (
      <button data-image="a" type="button" onClick={onPreview}>
        Preview
      </button>
    ));
    const List = host.patched<{
      filter: HostFilterModel;
      images: typeof images;
      totalCount: number;
    }>("ImageList", () => (
      <Card
        image={images[0] as (typeof images)[number]}
        onPreview={(event) => event.preventDefault()}
      />
    ));
    const Filtered = host.patched<{
      view: string;
      sidebarLoading: boolean;
      filterHook: typeof filterHook;
    }>("FilteredImageList", (props) => {
      useMemo(() => props.filterHook(filter), [props.filterHook]);
      return props.sidebarLoading ? null : (
        <List filter={filter} images={images} totalCount={72} />
      );
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root?.render(
        <Filtered
          view="gallery_images"
          sidebarLoading
          filterHook={filterHook}
        />,
      ),
    );
    await act(async () =>
      root?.render(
        <Filtered
          view="gallery_images"
          sidebarLoading={false}
          filterHook={filterHook}
        />,
      ),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(
      controller.getSession()?.getSnapshot().entry.variables.image_filter,
    ).toEqual({ galleries: { value: ["gallery-7"] } });
    expect(runs).toBe(1);
    expect(host.notices).toEqual([]);
  });

  it("replaces an entry when effective conditions change but the same image page is retained", async () => {
    const host = createHost();
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const filter = makeFilter();
    const images = [{ id: "a", paths: {} }];
    const Card = host.patched<{
      image: (typeof images)[number];
      onPreview?: React.MouseEventHandler;
    }>("ImageCard", ({ onPreview }) => (
      <button data-image="a" type="button" onClick={onPreview}>
        Preview
      </button>
    ));
    const List = host.patched<{
      filter: HostFilterModel;
      images: typeof images;
      totalCount: number;
    }>("ImageList", () => (
      <Card
        image={images[0] as (typeof images)[number]}
        onPreview={(event) => event.preventDefault()}
      />
    ));
    const Filtered = host.patched<{
      view: string;
      filterHook: (filter: HostFilterModel) => HostFilterModel;
    }>("FilteredImageList", (props) => {
      useMemo(() => props.filterHook(filter), [props.filterHook]);
      return <List filter={filter} images={images} totalCount={72} />;
    });
    const firstHook = (value: HostFilterModel) => ({
      ...value,
      makeFilter: () => ({ galleries: { value: ["one"] } }),
    });
    const secondHook = (value: HostFilterModel) => ({
      ...value,
      makeFilter: () => ({ galleries: { value: ["two"] } }),
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root?.render(<Filtered view="gallery_images" filterHook={firstHook} />),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    const first = controller.getSession();
    await act(async () =>
      root?.render(<Filtered view="gallery_images" filterHook={secondHook} />),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(first?.getSnapshot().status).toBe("closed");
    expect(
      controller.getSession()?.getSnapshot().entry.variables.image_filter,
    ).toEqual({ galleries: { value: ["two"] } });
  });

  it("keeps simultaneous list contexts separate and disposes the replaced session", async () => {
    const host = createHost();
    let leases = 0;
    const controller = installImageViewer(host.api, {
      acquire: () => {
        leases += 1;
        return () => {
          leases -= 1;
        };
      },
    });
    const firstFilter = makeFilter();
    const secondFilter = makeFilter();
    const firstImages = [{ id: "a", title: "First list image", paths: {} }];
    const secondImages = [{ id: "b", title: "Second list image", paths: {} }];
    const Card = host.patched<{
      image: (typeof firstImages)[number];
      onPreview?: React.MouseEventHandler;
    }>("ImageCard", ({ image, onPreview }) => (
      <button data-image={image.id} type="button" onClick={onPreview}>
        {image.title}
      </button>
    ));
    const List = host.patched<{
      filter: HostFilterModel;
      images: typeof firstImages;
      totalCount: number;
    }>("ImageList", ({ images }) => (
      <>
        {images.map((image) => (
          <Card
            key={image.id}
            image={image}
            onPreview={(event) => event.preventDefault()}
          />
        ))}
      </>
    ));
    const Filtered = host.patched<{
      view: string;
      filter: HostFilterModel;
      images: typeof firstImages;
      filterHook: (filter: HostFilterModel) => HostFilterModel;
    }>("FilteredImageList", (props) => {
      useMemo(
        () => props.filterHook(props.filter),
        [props.filterHook, props.filter],
      );
      return (
        <List filter={props.filter} images={props.images} totalCount={72} />
      );
    });
    const firstHook = (filter: HostFilterModel) => ({
      ...filter,
      makeFilter: () => ({
        galleries: { value: ["gallery-one"], modifier: "INCLUDES_ALL" },
      }),
    });
    const secondHook = (filter: HostFilterModel) => ({
      ...filter,
      makeFilter: () => ({
        performers: { value: ["performer-two"], modifier: "INCLUDES_ALL" },
      }),
    });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root?.render(
        <>
          <Filtered
            view="gallery_images"
            filter={firstFilter}
            images={firstImages}
            filterHook={firstHook}
          />
          <Filtered
            view="performer_images"
            filter={secondFilter}
            images={secondImages}
            filterHook={secondHook}
          />
        </>,
      ),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>("button[data-image='a']")
        ?.click(),
    );
    const first = controller.getSession();
    expect(first?.getSnapshot().entry).toMatchObject({
      kind: "gallery",
      variables: { image_filter: { galleries: { value: ["gallery-one"] } } },
    });
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>("button[data-image='b']")
        ?.click(),
    );
    expect(first?.getSnapshot()).toMatchObject({
      status: "closed",
      entry: { images: [] },
    });
    expect(controller.getSession()?.getSnapshot().entry).toMatchObject({
      kind: "performer",
      variables: { image_filter: { performers: { value: ["performer-two"] } } },
    });
    expect(leases).toBe(1);
    await act(async () => root?.render(null));
    expect(controller.getSession()).toBeNull();
    expect(leases).toBe(0);
  });

  it("cleans a portal render failure without invoking the original preview after takeover", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = createHost();
    host.api.ReactDOM.createPortal = () => {
      throw new Error("Portal unavailable");
    };
    host.api.hooks.useToast = () => ({
      toast: () => {
        throw new Error("Toast unavailable");
      },
    });
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const page = hostPage(host);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(controller.getSession()).toBeNull();
    expect(page.previews()).toBe(0);
    expect(document.querySelector("button[data-image]")).not.toBeNull();
  });

  it("retains the patch chain, original preview eligibility, and page installation", async () => {
    const host = createHost();
    for (const name of ["FilteredImageList", "ImageList", "ImageCard"]) {
      host.api.patch.instead(name, (props, second, third) => {
        const next = (typeof second === "function" ? second : third) as (
          props: unknown,
        ) => React.ReactNode;
        return next(props);
      });
    }
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    expect(installImageViewer(host.api, { acquire: () => () => {} })).toBe(
      controller,
    );
    host.api.patch.instead("ImageCard", (props, second, third) => (
      <div data-other-plugin>{third?.(props, second)}</div>
    ));
    const page = hostPage(host);
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(controller.getSession()?.getSnapshot().image?.id).toBe("images-1");
    expect(document.querySelectorAll(".glide-image-viewer")).toHaveLength(1);
    expect(document.querySelector("[data-other-plugin]")).not.toBeNull();
    expect(page.previews()).toBe(0);
    await act(async () => controller.getSession()?.close("button"));
    const Card = host.patched<{
      image: { id: string; paths: Record<string, never> };
      onPreview?: React.MouseEventHandler;
    }>("ImageCard", ({ onPreview }) => (
      <button data-selection type="button" onClick={onPreview}>
        Selected card
      </button>
    ));
    await act(async () =>
      root?.render(<Card image={{ id: "selected", paths: {} }} />),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>("button[data-selection]")
        ?.click(),
    );
    expect(controller.getSession()).toBeNull();
    expect(host.notices).toEqual([]);
  });

  it.each([
    ["zh-CN", "关闭"],
    ["zh-TW", "關閉"],
    ["fr-FR", "Close"],
  ])("inherits the host provider with %s and preserves focus", async (locale, closeLabel) => {
    const context = React.createContext({ locale: "en-GB" });
    const host = createHost();
    host.api.libraries.Intl.useIntl = () => React.useContext(context);
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const page = hostPage(host);
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root?.render(
        <context.Provider value={{ locale }}>{page.element}</context.Provider>,
      ),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(document.activeElement).toBe(input);
    expect(
      document
        .querySelector(".glide-image-viewer .glide-close-btn")
        ?.getAttribute("aria-label"),
    ).toBe(closeLabel);
    await act(async () => controller.getSession()?.close("button"));
    expect(document.activeElement).toBe(input);
  });

  it("falls back to the original preview with an explanation for an unverified entry", async () => {
    const host = createHost("zh-TW");
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const page = hostPage(host);
    if (host.api.components) delete host.api.components.ImageList;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root?.render(page.element));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
    );
    expect(controller.getSession()).toBeNull();
    expect(page.previews()).toBe(1);
    expect(host.notices[0]).toContain("已使用 Stash 預設圖片瀏覽器");
  });

  it.each([
    ["images", undefined],
    [
      "gallery_images",
      { galleries: { value: ["gallery-7"], modifier: "INCLUDES_ALL" } },
    ],
    [
      "performer_images",
      { performers: { value: ["performer-4"], modifier: "INCLUDES_ALL" } },
    ],
  ] as const)("opens and closes the clicked image in %s with the effective entry", async (view, implicit) => {
    const host = createHost();
    const controller = installImageViewer(host.api, {
      acquire: () => () => {},
    });
    const images = [
      { id: "a", title: "First image", paths: { thumbnail: "/a.jpg" } },
      { id: "b", title: "Clicked image", paths: { thumbnail: "/b.jpg" } },
    ];
    const Card = host.patched<{
      image: (typeof images)[number];
      onPreview?: React.MouseEventHandler;
    }>("ImageCard", ({ image, onPreview }) => (
      <a href={`/images/${image.id}`}>
        {image.title}
        <button type="button" onClick={onPreview}>
          Preview {image.id}
        </button>
      </a>
    ));
    const List = host.patched<{
      filter: HostFilterModel;
      images: typeof images;
      totalCount: number;
    }>("ImageList", (props) => (
      <>
        {props.images.map((image) => (
          <Card
            key={image.id}
            image={image}
            onPreview={(event) => event.preventDefault()}
          />
        ))}
      </>
    ));
    let hookRuns = 0;
    const filterHook = implicit
      ? (filter: HostFilterModel) => {
          hookRuns += 1;
          return {
            ...filter,
            makeFilter: () => ({ organized: true, ...implicit }),
          };
        }
      : undefined;
    const filter = makeFilter();
    const Filtered = host.patched<{
      view: string;
      filterHook?: typeof filterHook;
    }>("FilteredImageList", (props) => {
      useMemo(() => props.filterHook?.(filter), [props.filterHook]);
      return <List filter={filter} images={images} totalCount={72} />;
    });
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () =>
      root?.render(<Filtered view={view} filterHook={filterHook} />),
    );
    const url = location.href;
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>("a[href='/images/b'] button")
        ?.click(),
    );
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      image: { id: "b" },
      position: 27,
      entry: { variables: { image_filter: { organized: true, ...implicit } } },
    });
    expect(
      document.querySelector(".glide-image-viewer img")?.getAttribute("alt"),
    ).toBe("Clicked image");
    expect(location.href).toBe(url);
    expect(hookRuns).toBe(implicit ? 1 : 0);
    expect(document.querySelector("a[href='/images/b']")).not.toBeNull();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>("button[aria-label='关闭']")
        ?.click(),
    );
    expect(controller.getSession()).toBeNull();
    expect(document.querySelector(".glide-image-viewer")).toBeNull();
  });
});

it("shows real metadata, preserves original text and native modified links, and navigates after cleanup", async () => {
  const host = createHost("zh-TW");
  const destinations: string[] = [];
  Object.assign(host.api.libraries, {
    ReactRouterDOM: {
      useHistory: () => ({
        push: (path: string) => destinations.push(path),
        createHref: ({ pathname }: { pathname: string }) => `/stash${pathname}`,
      }),
    },
  });
  let finishHistory: (() => void) | undefined;
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () =>
      new Promise<void>((resolve) => {
        finishHistory = resolve;
      }),
    data: {
      page: async () => ({ totalCount: 72, images: [] }),
      image: async (id) => ({
        id,
        title: "",
        paths: { thumbnail: null },
        code: "CODE-001",
        date: "2026-11-01",
        photographer: "Original Photographer",
        details: "Untranslated description",
        urls: ["https://example.org/one", "https://example.org/two"],
        rating100: null,
        o_counter: 0,
        visual_files: [
          {
            basename: "primary-file.jpg",
            width: 2400,
            height: 1600,
            size: 2097152,
          },
          { basename: "secondary.jpg", width: 1, height: 1, size: 1 },
        ],
        performers: [
          { id: "p1", name: "First Performer" },
          { id: "p2", name: "Second Performer" },
        ],
        galleries: [
          { id: "g1", title: null, files: [{ path: "C:/media/gallery.zip" }] },
        ],
        studio: { id: "s1", name: "Original Studio" },
        tags: [{ id: "t1", name: "Original Tag" }],
      }),
    },
  });
  const page = hostPage(host);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 220));
  });
  const panel = document.querySelector(".glide-information-panel");
  // JSDOM has no text layout; the native link keeps the complete accessible title.
  expect(
    panel?.querySelector(".glide-information-title")?.getAttribute("title"),
  ).toBe("primary-file.jpg");
  expect(panel?.textContent).toContain("2400 × 1600");
  expect(panel?.textContent).toContain("2 MiB");
  expect(panel?.textContent).toContain("未評分");
  expect(panel?.textContent).toContain("Untranslated description");
  expect(panel?.textContent).toContain("gallery.zip");
  expect(panel?.querySelectorAll("a[target='_blank']")).toHaveLength(2);
  const performer = panel?.querySelector<HTMLAnchorElement>(
    "a[href='/stash/performers/p1']",
  );
  const modified = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
  });
  const nativeDefaults: boolean[] = [];
  document.addEventListener(
    "click",
    (event) => {
      nativeDefaults.push(event.defaultPrevented);
      event.preventDefault();
    },
    { once: true },
  );
  await act(async () => performer?.dispatchEvent(modified));
  expect(nativeDefaults).toEqual([false]);
  expect(controller.getSession()?.getSnapshot().status).toBe("open");
  await act(async () => performer?.click());
  expect(destinations).toEqual([]);
  await act(async () => finishHistory?.());
  expect(destinations).toEqual(["/performers/p1"]);
});

it.each([
  ["zh-CN", "信息", "未评分", "关闭面板"],
  ["zh-TW", "資訊", "未評分", "關閉面板"],
  ["fr-FR", "Information", "Unrated", "Close panel"],
])("hides absent metadata and exposes read-only zero semantics with working information controls for %s", async (locale, information, unrated, closePanel) => {
  const host = createHost(locale);
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 72, images: [] }),
      image: async (id) => ({
        id,
        title: null,
        paths: { thumbnail: null },
        code: null,
        date: null,
        photographer: null,
        details: null,
        urls: [],
        rating100: 0,
        o_counter: 0,
        visual_files: [],
        performers: [],
        galleries: [],
        studio: null,
        tags: [],
      }),
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(hostPage(host).element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  const toggle = document.querySelector<HTMLButtonElement>(
    `button[aria-label='${information}']`,
  );
  expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle?.click());
  const panel = document.querySelector<HTMLElement>(".glide-information-panel");
  expect(panel?.hidden).toBe(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 210));
  });
  expect(panel?.querySelector(".glide-rating")?.textContent).toContain(unrated);
  expect(
    panel?.querySelector(".glide-rating-number")?.classList.contains("unrated"),
  ).toBe(true);
  expect(
    panel?.querySelector(".glide-o-count")?.getAttribute("aria-label"),
  ).toBe("O Count: 0");
  expect(panel?.querySelectorAll(".glide-meta-row")).toHaveLength(0);
  expect(
    panel?.querySelectorAll(
      "a, input, .glide-rating button, .glide-o-count button",
    ),
  ).toHaveLength(0);
  await act(async () =>
    panel
      ?.querySelector<HTMLButtonElement>(`button[aria-label='${closePanel}']`)
      ?.click(),
  );
  expect(panel?.hidden).toBe(true);
  await act(async () => controller.getSession()?.close("unmount"));
});

it("follows the public host rating configuration without changing stored metadata", async () => {
  const host = createHost();
  let type = "stars";
  let reads = 0;
  Object.assign(host.api, {
    utils: {
      StashService: {
        getClient: () => ({ query: vi.fn() }),
        useConfiguration: () => ({
          data: { configuration: { ui: { ratingSystemOptions: { type } } } },
        }),
      },
    },
  });
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 72, images: [] }),
      image: async (id) => {
        reads++;
        return {
          id,
          title: "Original",
          paths: { thumbnail: null },
          code: null,
          date: null,
          photographer: null,
          details: null,
          urls: [],
          rating100: 85,
          o_counter: 3,
          visual_files: [],
          performers: [],
          galleries: [],
          studio: null,
          tags: [],
        };
      },
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(hostPage(host).element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  expect(document.querySelector(".glide-rating-number")?.textContent).toBe(
    "4.25",
  );
  type = "decimal";
  await act(async () =>
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" }),
  );
  expect(document.querySelector(".glide-rating-number")?.textContent).toBe(
    "8.5",
  );
  expect(document.querySelector(".glide-rating-stars .rated")).not.toBeNull();
  expect(document.querySelectorAll(".glide-rating-stars svg")).toHaveLength(1);
  expect(document.querySelector(".glide-rating-stars .rated")).not.toBeNull();
  expect(controller.getSession()?.getSnapshot().image?.rating100).toBe(85);
  expect(reads).toBe(1);
  await act(async () => controller.getSession()?.close("unmount"));
});

it("edits ratings with preserved invalid input, cancellation and real star commands", async () => {
  const host = createHost("zh-CN");
  const saved: (number | null)[] = [];
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
    motion: {
      now: () => 0,
      reducedMotion: () => false,
      requestFrame: () => 1,
      cancelFrame() {},
    },
    metadata: {
      rate: async (id, rating100) => {
        saved.push(rating100);
        return { id, rating100 };
      },
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(hostPage(host, "rated", undefined, { rating100: 85 }).element),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  expect(document.querySelectorAll(".glide-rating-stars .rated")).toHaveLength(
    4,
  );
  const previousMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    "matchMedia",
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: true }),
  });
  const lastStar = document.querySelector(".glide-rating-star:last-child");
  try {
    await act(async () =>
      lastStar?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    expect(
      [...document.querySelectorAll(".glide-rating-star svg")].map((icon) =>
        icon.getAttribute("fill"),
      ),
    ).toEqual(["none", "none", "none", "none", "none"]);
    await act(async () =>
      lastStar?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })),
    );
  } finally {
    if (previousMatchMedia)
      Object.defineProperty(window, "matchMedia", previousMatchMedia);
    else Reflect.deleteProperty(window, "matchMedia");
  }
  expect(document.querySelector(".glide-rating-number svg")).not.toBeNull();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>("button.glide-rating-number")
      ?.click(),
  );
  const input = document.querySelector<HTMLInputElement>(".glide-rating-input");
  expect(input?.value).toBe("4.25");
  expect(document.querySelector(".glide-rating-number svg")).toBeNull();
  const enter = async (value: string) => {
    await act(async () => {
      const field = document.querySelector<HTMLInputElement>(
        ".glide-rating-input",
      );
      if (!field) throw new Error("Rating input unavailable");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document
        .querySelector(".glide-rating-edit")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
  };
  await enter("4.211");
  expect(
    document.querySelector<HTMLInputElement>(".glide-rating-input")?.value,
  ).toBe("4.211");
  expect(document.querySelector(".glide-rating-error")?.textContent).toContain(
    "两位小数",
  );
  expect(document.querySelector(".glide-rating-error")?.textContent).toContain(
    "0.03 到 5",
  );
  expect(saved).toEqual([]);
  await enter("4.8");
  expect(saved).toEqual([96]);
  expect(document.querySelector(".glide-rating-number")?.textContent).toBe(
    "4.8",
  );
  expect(document.querySelectorAll(".glide-rating-stars .rated")).toHaveLength(
    5,
  );
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>("button.glide-rating-number")
      ?.click(),
  );
  await act(async () =>
    document.querySelector(".glide-rating-input")?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.querySelector(".glide-rating-input")).toBeNull();
  expect(controller.getSession()?.getSnapshot().status).toBe("open");
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        ".glide-rating-stars button:nth-child(2)",
      )
      ?.click(),
  );
  expect(saved).toEqual([96, 40]);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>("button.glide-rating-number")
      ?.click(),
  );
  await enter("");
  expect(saved).toEqual([96, 40, null]);
  expect(document.querySelector(".glide-rating-number")?.textContent).toBe(
    "未评分",
  );
  const star = document.querySelector(".glide-rating-star");
  const number = document.querySelector(".glide-rating-number");
  await act(async () => controller.getSession()?.close("button"));
  expect(document.querySelector(".glide-rating-star")).toBe(star);
  expect(document.querySelector(".glide-rating-number")).toBe(number);
  await act(async () => controller.getSession()?.close("unmount"));
});

it("shows the latest queued star rating immediately and clears an already selected rating", async () => {
  const host = createHost("en");
  const finish: (() => void)[] = [];
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
    metadata: {
      rate: (id, rating100) =>
        new Promise((resolve) => {
          finish.push(() => resolve({ id, rating100 }));
        }),
      rating: async (id) => ({ id, rating100: 100 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      hostPage(host, "rated", undefined, { rating100: 100 }).element,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  const select = async (star: number) =>
    act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          `.glide-rating-star:nth-child(${star})`,
        )
        ?.click();
    });
  const fills = () =>
    [...document.querySelectorAll(".glide-rating-star svg")].map((icon) =>
      icon.getAttribute("fill"),
    );
  await select(2);
  expect(fills()).toEqual([
    "currentColor",
    "currentColor",
    "none",
    "none",
    "none",
  ]);
  expect(controller.getSession()?.getSnapshot().image?.rating100).toBe(100);
  await select(3);
  expect(fills()).toEqual([
    "currentColor",
    "currentColor",
    "currentColor",
    "none",
    "none",
  ]);
  await act(async () => finish.shift()?.());
  expect(fills()).toEqual([
    "currentColor",
    "currentColor",
    "currentColor",
    "none",
    "none",
  ]);
  await act(async () => finish.shift()?.());
  await select(3);
  expect(fills()).toEqual(["none", "none", "none", "none", "none"]);
  await act(async () => finish.shift()?.());
  expect(controller.getSession()?.getSnapshot().image?.rating100).toBeNull();
  await act(async () => controller.getSession()?.close("unmount"));
});

it("restores the server rating when a pending star write fails", async () => {
  const host = createHost("en");
  let rejectWrite: (() => void) | undefined;
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
    metadata: {
      rate: () =>
        new Promise((_resolve, reject) => {
          rejectWrite = () => reject(new Error("Offline"));
        }),
      rating: async (id) => ({ id, rating100: 100 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      hostPage(host, "rated", undefined, { rating100: 100 }).element,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(".glide-rating-star:nth-child(2)")
      ?.click(),
  );
  expect(document.querySelectorAll(".glide-rating-star.rated")).toHaveLength(2);
  await act(async () => rejectWrite?.());
  expect(document.querySelectorAll(".glide-rating-star.rated")).toHaveLength(5);
  expect(controller.getSession()?.getSnapshot().ratingWrite.status).toBe(
    "failed",
  );
  await act(async () => controller.getSession()?.close("unmount"));
});

it("keeps rating, canvas input and history ownership while a host refresh replaces its image list", async () => {
  const host = createHost();
  const originalState = { key: "rating-refresh", state: { page: 2 } };
  history.replaceState(originalState, "", location.href);
  const controller = installImageViewer(host.api, {
    ...createBrowserLease(document, host.api.Event),
    viewport: () => ({ width: 1440, height: 900 }),
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  const filter = makeFilter();
  const image = {
    id: "refreshed",
    rating100: 85,
    paths: { thumbnail: "/thumb", image: "/original" },
    visual_files: [
      { __typename: "ImageFile" as const, width: 640, height: 480 },
    ],
  };
  const images = [image];
  const Card = host.patched<{
    onPreview?: React.MouseEventHandler;
    image: typeof image;
  }>("ImageCard", ({ onPreview }) => (
    <button type="button" data-image="refreshed" onClick={onPreview}>
      Preview
    </button>
  ));
  const List = host.patched<{
    filter: HostFilterModel;
    images: typeof images;
    totalCount: number;
  }>("ImageList", () => (
    <Card image={image} onPreview={(event) => event.preventDefault()} />
  ));
  const Filtered = host.patched<{ view: string; loading: boolean }>(
    "FilteredImageList",
    ({ loading }) => (
      <section>
        {loading ? (
          <p>Loading</p>
        ) : (
          <List filter={filter} images={images} totalCount={72} />
        )}
      </section>
    ),
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(<Filtered view="images" loading={false} />),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  const session = controller.getSession();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        ".glide-rating-stars button:nth-child(3)",
      )
      ?.click(),
  );
  expect(session?.getSnapshot().image?.rating100).toBe(60);
  await act(async () => root?.render(<Filtered view="images" loading />));
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().status).toBe("open");
  expect(document.querySelectorAll(".glide-image-viewer")).toHaveLength(1);
  await act(async () =>
    root?.render(<Filtered view="images" loading={false} />),
  );
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().image?.rating100).toBe(60);
  const canvas = document.querySelector<HTMLDivElement>(".glide-main-canvas");
  if (!canvas || !session) throw new Error("Viewer did not remain mounted");
  await act(async () => {
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 320,
      height: 240,
    });
  });
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  await act(async () => {
    canvas.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -100,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(session.getSnapshot().view.zoom).toBe(0.6);
  await act(async () => {
    const traversed = new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    history.back();
    await traversed;
    await session.whenClosed();
  });
  expect(controller.getSession()).toBeNull();
  expect(history.state).toEqual(originalState);
  expect(document.body.style.overflow).toBe("");
  expect(document.querySelector(".glide-image-viewer")).toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  expect(controller.getSession()?.getSnapshot().status).toBe("open");
  await act(async () => root?.render(<main>Another page</main>));
  expect(controller.getSession()).toBeNull();
  expect(document.querySelector(".glide-image-viewer")).toBeNull();
});

it.each([
  ["zh-CN", "编辑评分", "评分保存失败"],
  ["zh-TW", "編輯評分", "評分儲存失敗"],
  ["fr-FR", "Edit rating", "Rating could not be saved"],
])("uses the real host rating adapter and a visible page notification after closing for %s", async (locale, editLabel, failureText) => {
  const host = createHost(locale);
  host.api.hooks.useToast = () => ({
    toast: (message) => {
      if (
        "priority" in message &&
        typeof message.priority === "number" &&
        message.priority >= 100
      )
        host.notices.push(message.content);
    },
  });
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerRateImage")
            observer.error(new Error("Offline"));
          else {
            observer.next({
              data: {
                findImage: { __typename: "Image", id: "rated", rating100: 60 },
              },
            });
            observer.complete();
          }
        }),
    ),
  });
  Object.assign(host.api, {
    utils: { StashService: { getClient: () => client } },
  });
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(hostPage(host, "rated", undefined, { rating100: 85 }).element),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  expect(
    document
      .querySelector("button.glide-rating-number")
      ?.getAttribute("aria-label"),
  ).toBe(editLabel);
  await act(async () => {
    controller.getSession()?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    });
    controller.getSession()?.close("unmount");
  });
  await vi.waitFor(() => expect(host.notices).toHaveLength(1));
  expect(host.notices[0]).toContain(failureText);
  expect(host.notices[0]).toContain("rated (#rated)");
  expect(document.querySelector(".glide-image-viewer")).toBeNull();
  expect(client.cache.extract()["Image:rated"]).toMatchObject({
    rating100: 60,
  });
  client.stop();
});

it("routes native canvas wheel and pointer taps to the session while preserving desktop information", async () => {
  const host = createHost();
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1280, height: 800 }),
    acquire: () => () => {},
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 640,
        height: 480,
        release() {},
      }),
    },
  });
  const page = hostPage(host, "input", undefined, {
    paths: { thumbnail: "/thumb", image: "/original" },
    visual_files: [{ __typename: "ImageFile", width: 640, height: 480 }],
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  const session = controller.getSession();
  if (!session) throw new Error("Session did not open");
  const canvas = document.querySelector<HTMLDivElement>(".glide-main-canvas");
  if (!canvas) throw new Error("Canvas did not mount");
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 320, 240);
  await act(async () =>
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 320,
      height: 240,
    }),
  );
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  const wheel = new WheelEvent("wheel", {
    deltaY: -100,
    clientX: 240,
    clientY: 160,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    canvas.dispatchEvent(wheel);
  });
  expect(wheel.defaultPrevented).toBe(true);
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.6,
    offset: { x: -16, y: -8 },
  });
  for (const [pointerId, clientX] of [
    [11, 120],
    [12, 200],
  ]) {
    await act(async () => {
      canvas.dispatchEvent(
        Object.assign(
          new MouseEvent("pointerdown", {
            clientX,
            clientY: 120,
            bubbles: true,
            cancelable: true,
          }),
          { pointerId, pointerType: "touch" },
        ),
      );
    });
  }
  expect(
    document
      .querySelector(".glide-action-indicator")
      ?.classList.contains("active"),
  ).toBe(false);
  await act(async () => {
    canvas.dispatchEvent(
      Object.assign(new Event("pointercancel", { bubbles: true }), {
        pointerId: 11,
      }),
    );
  });
  vi.useFakeTimers();
  try {
    for (const type of ["pointerdown", "pointerup"]) {
      await act(async () => {
        canvas.dispatchEvent(
          Object.assign(
            new MouseEvent(type, {
              clientX: 160,
              clientY: 120,
              bubbles: true,
              cancelable: true,
            }),
            { pointerId: 1, pointerType: "mouse" },
          ),
        );
      });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(session.getSnapshot()).toMatchObject({
      controlsVisible: false,
      informationOpen: true,
    });
    expect(
      document
        .querySelector(".glide-image-viewer")
        ?.classList.contains("glide-controls-hidden"),
    ).toBe(true);
    expect(
      document.querySelector<HTMLDivElement>(".glide-information-panel")
        ?.hidden,
    ).toBe(false);
  } finally {
    await act(async () => session.close("unmount"));
    vi.useRealTimers();
  }
});
it.each([
  ["zh-CN", "展开辅助操作", "减少 1", "重置为 0", "O Count 保存失败"],
  ["zh-TW", "展開輔助操作", "減少 1", "重設為 0", "O Count 儲存失敗"],
  [
    "fr-FR",
    "More actions",
    "Subtract one",
    "Reset to zero",
    "O Count could not be saved",
  ],
])("operates the O Count accordion and reports an original-image failure after closing for %s", async (locale, more, subtract, reset, failureText) => {
  const host = createHost(locale);
  let saved = 0;
  let failReset: (() => void) | undefined;
  const mutations: string[] = [];
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          const name = operation.operationName;
          if (name === "GlideViewerOCount") {
            observer.next({
              data: {
                findImage: {
                  __typename: "Image",
                  id: "counted",
                  o_counter: saved,
                },
              },
            });
          } else {
            mutations.push(name);
            if (name === "GlideViewerResetO") {
              failReset = () => observer.error(new Error("Offline"));
              return;
            }
            const field =
              name === "GlideViewerIncrementO"
                ? "imageIncrementO"
                : "imageDecrementO";
            saved =
              name === "GlideViewerIncrementO"
                ? saved + 1
                : Math.max(0, saved - 1);
            observer.next({ data: { [field]: saved } });
          }
          observer.complete();
        }),
    ),
  });
  Object.assign(host.api, {
    utils: { StashService: { getClient: () => client } },
  });
  const controller = installImageViewer(host.api, {
    viewport: () => ({ width: 1440, height: 900 }),
    acquire: () => () => {},
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(
      hostPage(host, "counted", undefined, { rating100: 85, o_counter: 0 })
        .element,
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );

  await act(async () => {
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" });
  });
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (node) => node.getAttribute("aria-label") === label,
    );
  expect(button("O Count +1")).toBeDefined();
  expect(button(more)?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => button(more)?.click());
  expect(
    document.querySelector(".glide-o-count-drawer")?.classList.contains("open"),
  ).toBe(true);
  expect(button(subtract)?.disabled).toBe(true);
  expect(button(reset)?.disabled).toBe(true);
  await act(async () => button("O Count +1")?.click());
  expect(document.querySelector(".glide-o-count-value")?.textContent).toBe("1");
  expect(button(subtract)?.disabled).toBe(false);
  await act(async () => button(subtract)?.click());
  expect(document.querySelector(".glide-o-count-value")?.textContent).toBe("0");
  await act(async () => button("O Count +1")?.click());
  await act(async () => {
    button(reset)?.click();
    controller.getSession()?.close("unmount");
  });
  await act(async () => failReset?.());
  await vi.waitFor(() =>
    expect(host.notices.some((message) => message.includes(failureText))).toBe(
      true,
    ),
  );
  expect(host.notices.at(-1)).toContain("counted (#counted)");
  expect(mutations).toEqual([
    "GlideViewerIncrementO",
    "GlideViewerDecrementO",
    "GlideViewerIncrementO",
    "GlideViewerResetO",
  ]);
  expect(client.cache.extract()["Image:counted"]).toMatchObject({
    o_counter: 1,
  });
  client.stop();
});

it.each([
  ["zh-CN", "拖动手柄收起信息"],
  ["zh-TW", "拖動手柄收起資訊"],
  ["en", "Drag handle to close information"],
  ["ja", "Drag handle to close information"],
])("binds the real information handle and localizes its action for %s", async (locale, label) => {
  const host = createHost(locale);
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    viewport: () => ({ width: 390, height: 844 }),
  });
  const Page = hostPage(host);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(Page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  await act(async () =>
    controller
      .getSession()
      ?.dispatch({ type: "toggle-information", source: "button" }),
  );
  const handle = document.querySelector<HTMLElement>(
    `.glide-drawer-handle[aria-label="${label}"]`,
  );
  expect(handle).not.toBeNull();
  const pointer = (type: string, y: number) =>
    Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y }),
      { pointerId: 7, pointerType: "touch" },
    );
  await act(async () => {
    document
      .querySelector(".glide-information-scroll")
      ?.dispatchEvent(pointer("pointerdown", 0));
    window.dispatchEvent(pointer("pointermove", -400));
    window.dispatchEvent(pointer("pointerup", -400));
  });
  expect(controller.getSession()?.getSnapshot().informationOpen).toBe(true);
  await act(async () => handle?.dispatchEvent(pointer("pointerdown", 0)));
  await act(async () =>
    controller.getSession()?.handleInput({ type: "interrupt" }),
  );
  await act(async () => handle?.dispatchEvent(pointer("pointerdown", 0)));
  await act(async () => window.dispatchEvent(pointer("pointermove", 100)));
  await act(async () => window.dispatchEvent(pointer("pointerup", 100)));
  expect(controller.getSession()?.getSnapshot().informationOpen).toBe(false);
  expect(
    document.querySelector<HTMLElement>(".glide-information-panel")?.hidden,
  ).toBe(true);
});

it.each([
  false,
  true,
])("keeps a ready preview aligned with a deferred original after collection refresh %s", async (refresh) => {
  const host = createHost();
  let finishOriginal!: () => void;
  let finishRefresh!: (value: {
    totalCount: number;
    images: ViewerImage[];
  }) => void;
  const image: ViewerImage = {
    id: "layered",
    paths: { thumbnail: "/thumb", image: "/original" },
    visual_files: [{ __typename: "ImageFile", width: 3840, height: 2160 }],
  };
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
      image: async () => image,
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:preview",
        width: 320,
        height: 180,
        release() {},
      }),
      prepareOriginal: async () => {
        await new Promise<void>((resolve) => {
          finishOriginal = resolve;
        });
        return {
          url: "http://localhost/original.jpg",
          width: 3840,
          height: 2160,
          decoding: "deferred",
          release() {},
        };
      },
    },
  });
  const page = hostPage(host, "layered", undefined, image);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("button[data-image]")?.click(),
  );
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot().media.display).toBe(
      "thumbnail",
    ),
  );
  expect(document.querySelector(".glide-main-media")?.getAttribute("src")).toBe(
    "data:preview",
  );
  await act(async () => {
    finishOriginal();
  });
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot().media.display).toBe(
      "original",
    ),
  );
  await act(async () => {
    controller.getSession()?.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 960,
      height: 540,
    });
  });
  const foreground =
    document.querySelector<HTMLImageElement>(".glide-main-media");
  const preview = document.querySelector<HTMLImageElement>(
    ".glide-main-preview",
  );
  expect(foreground?.getAttribute("src")).toBe("http://localhost/original.jpg");
  expect(preview?.getAttribute("src")).toBe("data:preview");
  expect(foreground?.getAttribute("decoding")).toBe("async");
  expect(preview?.style.transform).toBe(foreground?.style.transform);
  expect(preview?.style.width).toBe(foreground?.style.width);
  expect(preview?.nextElementSibling).toBe(foreground);
  if (refresh) {
    const session = controller.getSession();
    if (!session) throw new Error("Viewer session is unavailable");
    await act(async () => {
      expect(
        controller.refresh(session.getSnapshot().entry, "layered-refresh"),
      ).toBe("accepted");
    });
    await act(async () => finishRefresh({ totalCount: 1, images: [image] }));
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot().media.display).toBe(
        "original",
      ),
    );
    const layers = document.querySelectorAll<HTMLImageElement>(
      ".glide-main-page img",
    );
    expect(layers).toHaveLength(2);
    expect(layers[0]?.style.position).toBe("absolute");
    expect(layers[0]?.style.transform).toBe(layers[1]?.style.transform);
    expect(layers[0]?.style.width).toBe(layers[1]?.style.width);
  }
  await act(async () => controller.getSession()?.close("unmount"));
});

function entityPage(
  host: ReturnType<typeof createHost>,
  kind: "gallery" | "performer" | "studio" | "tag" | "gallery_add",
) {
  let entityId = {
    gallery: "15",
    performer: "6",
    studio: "4",
    tag: "7",
    gallery_add: "19",
  }[kind];
  const field = {
    gallery: "galleries",
    performer: "performers",
    studio: "studios",
    tag: "tags",
    gallery_add: "galleries",
  }[kind];
  const entityField = kind === "gallery_add" ? "gallery" : kind;
  const component = {
    gallery: "GalleryImagesPanel",
    performer: "PerformerImagesPanel",
    studio: "StudioPage",
    tag: "TagPage",
    gallery_add: "GalleryAddPanel",
  }[kind];
  let mode = "grid";
  let scoped = true;
  let constraint: Record<string, import("../src/viewer/session").JsonValue> =
    {};
  let filter = makeFilter();
  let images: ViewerImage[] = [
    { id: `${kind}-first`, paths: { thumbnail: null } },
    { id: `${kind}-second`, paths: { thumbnail: null } },
  ];
  const native = vi.fn();
  function Grid(props: {
    images: readonly ViewerImage[];
    onPreview(index: number, event: React.MouseEvent): void;
  }) {
    return (
      <button
        data-entity={kind}
        type="button"
        onClick={(event) => props.onPreview(1, event)}
      >
        Preview
      </button>
    );
  }
  function Wall(props: {
    images: readonly ViewerImage[];
    handleImageOpen(index: number): void;
  }) {
    return (
      <button
        data-entity={kind}
        type="button"
        onClick={() => props.handleImageOpen(1)}
      >
        Preview
      </button>
    );
  }
  const List = host.patched<import("../src/host/stash/types").ImageListProps>(
    "ImageList",
    (props) =>
      mode === "grid" ? (
        <Grid images={props.images} onPreview={native} />
      ) : (
        <Wall images={props.images} handleImageOpen={native} />
      ),
  );
  const Filtered = host.patched<{
    view?: string;
    filterHook: (filter: HostFilterModel) => HostFilterModel;
  }>("FilteredImageList", (props) => {
    props.filterHook(filter);
    return <List filter={filter} images={images} totalCount={175} />;
  });
  const Panel = host.patched<{
    gallery?: { id: string };
    performer?: { id: string };
    studio?: { id: string };
    tag?: { id: string };
  }>(component, (props) => (
    <Filtered
      view={kind === "gallery_add" ? undefined : `${kind}_images`}
      filterHook={(model) => ({
        ...model,
        makeFilter: () => ({
          ...model.makeFilter(),
          [field]: {
            value: [
              scoped
                ? ((
                    props.gallery ??
                    props.performer ??
                    props.studio ??
                    props.tag
                  )?.id ?? "")
                : "other",
            ],
            modifier:
              kind === "studio"
                ? "INCLUDES"
                : kind === "gallery_add"
                  ? "EXCLUDES"
                  : "INCLUDES_ALL",
            ...(kind === "studio" || kind === "tag"
              ? { depth: -1, excludes: ["excluded-child"] }
              : {}),
            ...constraint,
          },
        }),
      })}
    />
  ));
  return {
    element: (id = entityId) => <Panel {...{ [entityField]: { id } }} />,
    native,
    mode(value: string) {
      mode = value;
    },
    entity(value: string) {
      entityId = value;
    },
    scoped(value: boolean) {
      scoped = value;
    },
    constraint(value: typeof constraint) {
      constraint = value;
    },
    filter(value: HostFilterModel) {
      filter = value;
    },
    images(value: ViewerImage[]) {
      images = value;
    },
  };
}

it.each([
  "gallery",
  "performer",
  "studio",
  "tag",
  "gallery_add",
] as const)("binds %s Grid and Wall to the actual entity, effective query and clicked position", async (kind) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, { acquire: () => () => {} });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = entityPage(host, kind);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  for (const mode of ["grid", "wall"]) {
    page.mode(mode);
    await act(async () => root?.render(<App>{page.element()}</App>));
    await act(async () =>
      document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
    );
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      image: { id: `${kind}-second` },
      position: 27,
      entry: {
        intent: mode === "grid" ? "image-preview" : "image-wall",
        source:
          kind === "gallery"
            ? { kind: "gallery_images", entityId: "15", galleryId: "15" }
            : kind === "gallery_add"
              ? {
                  kind: "gallery_add_images",
                  entityId: "19",
                  excludedGalleryId: "19",
                }
              : {
                  kind: `${kind}_images`,
                  entityId:
                    kind === "studio" ? "4" : kind === "tag" ? "7" : "6",
                },
        variables: {
          filter: {
            q: "portrait",
            page: 2,
            per_page: 25,
            sort: "random_12345",
            direction: "DESC",
          },
          image_filter: {
            organized: true,
            [kind === "gallery" || kind === "gallery_add"
              ? "galleries"
              : kind === "studio"
                ? "studios"
                : kind === "tag"
                  ? "tags"
                  : "performers"]: {
              value: [
                kind === "gallery"
                  ? "15"
                  : kind === "gallery_add"
                    ? "19"
                    : kind === "studio"
                      ? "4"
                      : kind === "tag"
                        ? "7"
                        : "6",
              ],
              modifier:
                kind === "studio"
                  ? "INCLUDES"
                  : kind === "gallery_add"
                    ? "EXCLUDES"
                    : "INCLUDES_ALL",
              ...(kind === "studio" || kind === "tag"
                ? { depth: -1, excludes: ["excluded-child"] }
                : {}),
            },
          },
        },
      },
    });
    expect(page.native).not.toHaveBeenCalled();
    await act(async () => controller.getSession()?.close("button"));
  }
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
  );
  const previousList = controller.getSession()?.getSnapshot().entry.listId;
  page.entity("replacement");
  await act(async () => root?.render(<App>{page.element()}</App>));
  expect(controller.getSession()).toBeNull();
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
  );
  expect(controller.getSession()?.getSnapshot().entry.source?.entityId).toBe(
    "replacement",
  );
  expect(controller.getSession()?.getSnapshot().entry.listId).not.toBe(
    previousList,
  );
});

it.each([
  "gallery",
  "performer",
  "studio",
  "tag",
  "gallery_add",
] as const)("isolates simultaneous %s lists and refreshes only the owning observed collection", async (kind) => {
  const host = createHost("en");
  const requests: Array<{
    variables: import("../src/viewer/session").EntrySnapshot["variables"];
    resolve(value: {
      totalCount: number;
      images: readonly ViewerImage[];
    }): void;
  }> = [];
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: {
      page: (variables) =>
        new Promise((resolve) => requests.push({ variables, resolve })),
      image: async () => null,
    },
  });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = entityPage(host, kind);
  const render = () => (
    <App>
      <section data-list="first">{page.element("first")}</section>
      <section data-list="second">{page.element("second")}</section>
    </App>
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(render()));
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[data-list="second"] button')
      ?.click(),
  );
  const session = controller.getSession();
  const listId = session?.getSnapshot().entry.listId;
  expect(session?.getSnapshot().entry.source?.entityId).toBe("second");
  page.mode("wall");
  page.images([
    { id: `${kind}-first`, paths: { thumbnail: null } },
    { id: `${kind}-second`, paths: { thumbnail: null } },
  ]);
  await act(async () => root?.render(render()));
  expect(requests).toHaveLength(0);
  page.filter({
    ...makeFilter(),
    currentPage: 3,
    makeFindFilter: () => ({ ...makeFilter().makeFindFilter(), page: 3 }),
  });
  page.images([
    { id: "page3-first", paths: { thumbnail: null } },
    { id: "page3-second", paths: { thumbnail: null } },
  ]);
  await act(async () => root?.render(render()));
  expect(requests).toHaveLength(0);
  page.filter({
    ...makeFilter(),
    searchTerm: "new query",
    makeFindFilter: () => ({
      ...makeFilter().makeFindFilter(),
      q: "new query",
    }),
  });
  await act(async () => root?.render(render()));
  expect(requests).toHaveLength(1);
  expect(requests[0]?.variables).toMatchObject({
    filter: { q: "new query", page: 1, per_page: 50, sort: "random_12345" },
    image_filter: {
      [kind === "gallery" || kind === "gallery_add"
        ? "galleries"
        : kind === "studio"
          ? "studios"
          : kind === "tag"
            ? "tags"
            : "performers"]: { value: ["second"] },
    },
  });
  expect(session?.getSnapshot()).toMatchObject({
    refreshing: true,
    position: 27,
    entry: { listId },
  });
  await act(async () =>
    requests[0]?.resolve({
      totalCount: 175,
      images: Array.from({ length: 50 }, (_, index) => ({
        id: `fresh-${index}`,
        paths: { thumbnail: null },
      })),
    }),
  );
  expect(session?.getSnapshot()).toMatchObject({
    refreshing: false,
    image: { id: "fresh-26" },
    position: 27,
  });
  page.images([
    { id: "changed-first", paths: { thumbnail: null } },
    { id: "changed-second", paths: { thumbnail: null } },
  ]);
  await act(async () => root?.render(render()));
  expect(requests).toHaveLength(2);
  await act(async () => root?.render(<App>{page.element("third")}</App>));
  expect(controller.getSession()).toBeNull();
  await act(async () =>
    requests[1]?.resolve({
      totalCount: 175,
      images: [{ id: "late", paths: { thumbnail: null } }],
    }),
  );
  expect(controller.getSession()).toBeNull();
  expect(page.native).not.toHaveBeenCalled();
});

it.each([
  "gallery",
  "performer",
  "studio",
  "tag",
  "gallery_add",
] as const)("retains one native %s preview when entity identity is unavailable", async (kind) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, { acquire: () => () => {} });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = entityPage(host, kind);
  page.entity("");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(<App>{page.element()}</App>));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
  );
  expect(page.native).toHaveBeenCalledTimes(1);
  expect(controller.getSession()).toBeNull();
});

it.each([
  "gallery",
  "performer",
  "studio",
  "tag",
  "gallery_add",
] as const)("keeps native %s preview when its effective query does not contain the entity scope", async (kind) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, { acquire: () => () => {} });
  const App = host.patched<{ children?: React.ReactNode }>(
    "App",
    ({ children }) => children,
  );
  const page = entityPage(host, kind);
  page.scoped(false);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(<App>{page.element()}</App>));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-entity]")?.click(),
  );
  expect(page.native).toHaveBeenCalledTimes(1);
  expect(controller.getSession()).toBeNull();
});

function galleryPage(host: ReturnType<typeof createHost>, kind = "galleries") {
  let mode = "grid";
  let selecting = false;
  let entityId =
    kind === "performer_galleries"
      ? "6"
      : kind === "studio_galleries"
        ? "4"
        : "7";
  let galleries = [
    {
      id: "15",
      image_count: 1051,
      paths: { cover: null, preview: "/preview" },
    },
  ];
  const native = vi.fn();
  const selected = vi.fn();
  function Scrubber(props: {
    imageCount: number;
    previewPath: string;
    onClick: (index: number) => void;
  }) {
    return (
      <button
        type="button"
        data-wall-scrubber
        onClick={(event) => {
          event.stopPropagation();
          props.onClick(1050);
        }}
      >
        Scrub
      </button>
    );
  }
  function Wall(props: {
    gallery: (typeof galleries)[number];
    selecting?: boolean;
  }) {
    React.useState(false);
    return (
      // biome-ignore lint/a11y/useSemanticElements: Mirrors the selected host Wall component.
      <section
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: Mirrors the selected host Wall component.
        role="button"
        data-wall
        tabIndex={0}
        onClick={(event) => (selecting ? selected(event.shiftKey) : native(0))}
        onKeyPress={() => native(0)}
      >
        <img alt="" />
        <a
          data-detail
          href={`/galleries/${props.gallery.id}`}
          onClick={(event) => event.stopPropagation()}
        >
          Detail
        </a>
        <Scrubber
          imageCount={props.gallery.image_count}
          previewPath={props.gallery.paths.preview}
          onClick={native}
        />
      </section>
    );
  }
  function Preview(props: {
    gallery: (typeof galleries)[number];
    onPreview?: React.MouseEventHandler;
    onScrubberClick?: (index: number) => void;
  }) {
    return (
      <>
        <button data-gallery-button type="button" onClick={props.onPreview}>
          Preview
        </button>
        <button
          data-gallery-scrubber
          type="button"
          onClick={() => props.onScrubberClick?.(1050)}
        >
          Scrub
        </button>
      </>
    );
  }
  const Card = host.patched<{
    gallery: (typeof galleries)[number];
    selecting?: boolean;
    onPreview?: (index: number, event?: React.MouseEvent) => void;
  }>("GalleryCard.Image", (props) => (
    <>
      <Preview
        gallery={props.gallery}
        onPreview={props.selecting ? undefined : (e) => props.onPreview?.(0, e)}
        onScrubberClick={
          props.selecting ? undefined : (i) => props.onPreview?.(i)
        }
      />
      <span />
    </>
  ));
  const List = host.patched<{ galleries: typeof galleries }>(
    "GalleryList",
    (props) => (
      <div>
        {props.galleries.map((gallery) =>
          mode === "wall" ? (
            <Wall key={gallery.id} gallery={gallery} selecting={selecting} />
          ) : mode === "list" ? (
            <a
              key={gallery.id}
              data-list-link
              href={`/galleries/${gallery.id}`}
            >
              Gallery
            </a>
          ) : (
            <Card
              key={gallery.id}
              gallery={gallery}
              selecting={selecting}
              onPreview={native}
            />
          ),
        )}
      </div>
    ),
  );
  const Filtered = host.patched<{ view: string }>("FilteredGalleryList", () => (
    <List galleries={galleries} />
  ));
  const Panel = host.patched<{
    performer?: { id: string };
    studio?: { id: string };
    tag?: { id: string };
  }>(
    kind === "performer_galleries"
      ? "PerformerGalleriesPanel"
      : kind === "studio_galleries"
        ? "StudioPage"
        : "TagPage",
    () => <Filtered view={kind} />,
  );
  return {
    native,
    selected,
    element: () =>
      kind === "galleries" ? (
        <Filtered view={kind} />
      ) : (
        <Panel
          performer={{ id: entityId }}
          studio={{ id: entityId }}
          tag={{ id: entityId }}
        />
      ),
    remove() {
      galleries = [];
    },
    mode(value: string) {
      mode = value;
    },
    selecting(value: boolean) {
      selecting = value;
    },
    entity(value: string) {
      entityId = value;
    },
    count(value: number) {
      galleries = [
        {
          id: "15",
          image_count: value,
          paths: { cover: null, preview: "/preview" },
        },
      ];
    },
  };
}

it.each([
  "galleries",
  "performer_galleries",
  "studio_galleries",
  "tag_galleries",
])("opens %s from the actual button and scrubber with a fixed gallery query", async (kind) => {
  const host = createHost("en");
  const pageRequest = vi.fn(
    async (
      _variables: import("../src/viewer/session").EntrySnapshot["variables"],
    ) => new Promise<never>(() => {}),
  );
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: pageRequest, image: async () => null },
  });
  const page = galleryPage(host, kind);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-gallery-button]")?.click(),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1,
    entry: { source: { kind, galleryId: "15" }, intent: "gallery-button" },
  });
  expect(pageRequest.mock.calls[0]?.[0]).toEqual({
    filter: { page: 1, per_page: 50, sort: "path", direction: "ASC" },
    image_filter: { galleries: { value: ["15"], modifier: "INCLUDES" } },
  });
  await act(async () => controller.getSession()?.close("button"));
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>("[data-gallery-scrubber]")
      ?.click(),
  );
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1051,
    entry: { intent: "gallery-scrubber", source: { kind, galleryId: "15" } },
  });
  expect(page.native).not.toHaveBeenCalled();
  const session = controller.getSession();
  page.remove();
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBe(session);
  await act(async () => root?.render(null));
  expect(controller.getSession()).toBeNull();
});

it.each([
  "galleries",
  "performer_galleries",
  "studio_galleries",
  "tag_galleries",
])("submits one actual Wall gesture in %s and keeps selection and List navigation", async (kind) => {
  const host = createHost("en");
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: () => new Promise(() => {}), image: async () => null },
  });
  const open = vi.spyOn(controller, "open");
  const page = galleryPage(host, kind);
  page.mode("wall");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-wall-scrubber]")?.click(),
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1051,
    entry: { intent: "gallery-scrubber", source: { kind } },
  });
  expect(page.native).not.toHaveBeenCalled();
  await act(async () => controller.getSession()?.close("button"));
  await act(async () =>
    document.querySelector<HTMLElement>("[data-wall] img")?.click(),
  );
  expect(open).toHaveBeenCalledTimes(2);
  expect(controller.getSession()?.getSnapshot()).toMatchObject({
    position: 1,
    entry: { intent: "gallery-cover" },
  });
  await act(async () => controller.getSession()?.close("button"));
  await act(async () =>
    document.querySelector("[data-wall]")?.dispatchEvent(
      new KeyboardEvent("keypress", {
        key: "Enter",
        charCode: 13,
        bubbles: true,
      }),
    ),
  );
  expect(open).toHaveBeenCalledTimes(3);
  await act(async () => controller.getSession()?.close("button"));
  page.selecting(true);
  await act(async () => root?.render(page.element()));
  await act(async () =>
    document
      .querySelector("[data-wall] img")
      ?.dispatchEvent(
        new MouseEvent("click", { shiftKey: true, bubbles: true }),
      ),
  );
  expect(page.selected).toHaveBeenCalledWith(true);
  expect(open).toHaveBeenCalledTimes(3);
  page.mode("list");
  await act(async () => root?.render(page.element()));
  expect(document.querySelector("[data-list-link]")?.getAttribute("href")).toBe(
    "/galleries/15",
  );
  expect(document.querySelector("[data-gallery-button]")).toBeNull();
});

it("refreshes a gallery count change after card removal but closes on a changed source entity", async () => {
  const host = createHost("en");
  const pageRequest = vi.fn(async () => new Promise<never>(() => {}));
  const controller = installImageViewer(host.api, {
    acquire: () => () => {},
    data: { page: pageRequest, image: async () => null },
  });
  const page = galleryPage(host, "performer_galleries");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root?.render(page.element()));
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-gallery-button]")?.click(),
  );
  const session = controller.getSession();
  page.remove();
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBe(session);
  page.count(2);
  await act(async () => root?.render(page.element()));
  expect(session?.getSnapshot()).toMatchObject({
    refreshing: true,
    collectionVersion: 2,
  });
  expect(pageRequest).toHaveBeenCalledTimes(2);
  page.entity("another-performer");
  await act(async () => root?.render(page.element()));
  expect(controller.getSession()).toBeNull();
});
