import { expect, it, vi } from "vitest";
import type { VideoEvent } from "../src/viewer/media/native-video";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

const video: ViewerImage = {
  id: "video",
  paths: { thumbnail: "/thumbnail", image: "/original.mp4" },
  visual_files: [
    {
      id: "video-file",
      __typename: "VideoFile",
      video_codec: "h264",
      width: 640,
      height: 360,
    },
  ],
};
const entry = (images: readonly ViewerImage[] = [video]): EntrySnapshot => ({
  listId: "native-video",
  generation: 1,
  kind: "images",
  images,
  totalCount: images.length,
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
});

it.each([
  "idle",
  "ended",
])("allows information and pull-down gestures on a video preview after %s", async (state) => {
  let report: ((event: VideoEvent) => void) | undefined;
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 400, height: 800 }),
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:thumb",
        width: 64,
        height: 36,
        release() {},
      }),
    },
    video: {
      create(_url, next) {
        report = next;
        return { mount() {}, play: async () => {}, release() {} };
      },
    },
  }).open(entry(), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  const pointer = (
    type: "pointerdown" | "pointermove" | "pointerup",
    y: number,
  ) =>
    session.handleInput({ type, pointerId: 1, pointerType: "touch", x: 0, y });
  try {
    session.dispatch({
      type: "measure-canvas",
      width: 400,
      height: 800,
      source: "layout",
    });
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.display).toBe("thumbnail"),
    );
    if (state === "ended") {
      session.dispatch({ type: "play-video", source: "button" });
      report?.({ type: "playing" });
      expect(pointer("pointerdown", 0)).toBe("ignored");
      report?.({ type: "ended" });
    }
    expect(session.dispatch({ type: "zoom-in", source: "button" })).toBe(
      "ignored",
    );
    expect(
      session.dispatch({ type: "set-rotation", rotation: 90, source: "menu" }),
    ).toBe("ignored");
    pointer("pointerdown", 0);
    pointer("pointermove", -240);
    pointer("pointerup", -240);
    expect(session.getSnapshot().informationOpen).toBe(true);
    session.dispatch({ type: "toggle-information", source: "button" });
    pointer("pointerdown", 0);
    pointer("pointermove", 240);
    pointer("pointerup", 240);
    expect(session.getSnapshot().status).toBe("closed");
  } finally {
    session.close("unmount");
  }
});

it("loads only the selected main video original after an explicit play command", async () => {
  const create = vi.fn((_url: string) => ({
    mount() {},
    play: async () => {},
    release() {},
  }));
  const request = vi.fn(async () => new Response(new Uint8Array([1])));
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request,
      decode: async () => ({
        url: "data:thumb",
        width: 64,
        height: 36,
        release() {},
      }),
    },
    video: { create },
  });
  const session = controller.open(
    entry([
      video,
      { ...video, id: "neighbor", paths: { image: "/neighbor.mp4" } },
    ]),
    video.id,
  ).session;
  if (!session) throw new Error("Viewer session did not open");
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.display).toBe("thumbnail"),
  );
  expect(create).not.toHaveBeenCalled();
  expect(request.mock.calls.flat()).not.toContain("/original.mp4");
  expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
    "accepted",
  );
  expect(create.mock.calls[0]?.[0]).toBe("/original.mp4");
  expect(session.getSnapshot().media.video).toMatchObject({
    active: true,
    status: "loading",
  });
  expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
    "ignored",
  );
  expect(create).toHaveBeenCalledTimes(1);
  session.close("unmount");
});

it("retains a paused native player, releases at natural end, and ignores old events after navigation or close", () => {
  const reports: ((event: VideoEvent) => void)[] = [];
  const releases: ReturnType<typeof vi.fn>[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    video: {
      create(_url, report) {
        reports.push(report);
        const release = vi.fn();
        releases.push(release);
        return { mount() {}, play: async () => {}, release };
      },
    },
  });
  const session = controller.open(
    entry([video, { id: "image", paths: {} }]),
    video.id,
  ).session;
  if (!session) throw new Error("Viewer session did not open");
  session.dispatch({ type: "play-video", source: "button" });
  reports[0]?.({ type: "playing" });
  reports[0]?.({ type: "pause" });
  expect(session.getSnapshot().media.video).toMatchObject({
    active: true,
    status: "paused",
  });
  expect(releases[0]).not.toHaveBeenCalled();
  reports[0]?.({ type: "ended" });
  expect(session.getSnapshot().media.video).toMatchObject({
    active: false,
    status: "idle",
  });
  expect(releases[0]).toHaveBeenCalledTimes(1);
  session.dispatch({ type: "play-video", source: "button" });
  session.dispatch({ type: "next", source: "button" });
  expect(releases[1]).toHaveBeenCalledTimes(1);
  reports[1]?.({ type: "playing" });
  expect(session.getSnapshot().media.video.active).toBe(false);
  session.dispatch({ type: "previous", source: "button" });
  session.dispatch({ type: "play-video", source: "button" });
  session.close("unmount");
  expect(releases[2]).toHaveBeenCalledTimes(1);
  reports[2]?.({ type: "playing" });
  expect(session.getSnapshot().media.video.active).toBe(false);
});

it("fails after thirty seconds without native progress, excludes active pause, and retries only explicit recoverable failures", async () => {
  vi.useFakeTimers();
  const reports: ((event: VideoEvent) => void)[] = [];
  const release = vi.fn();
  const create = vi.fn((_url: string, report: (event: VideoEvent) => void) => {
    reports.push(report);
    return { mount() {}, play: async () => {}, release };
  });
  const session = createViewerController({
    acquire: () => () => {},
    video: { create },
  }).open(entry(), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  try {
    session.dispatch({ type: "play-video", source: "button" });
    await vi.advanceTimersByTimeAsync(29_000);
    reports[0]?.({ type: "progress", value: 2 });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(session.getSnapshot().media.video.active).toBe(true);
    reports[0]?.({ type: "progress", value: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.getSnapshot().media.video).toMatchObject({
      active: false,
      status: "failed",
    });
    expect(release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(create).toHaveBeenCalledTimes(1);
    session.dispatch({ type: "play-video", source: "button" });
    reports[1]?.({ type: "pause" });
    reports[1]?.({ type: "waiting" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.getSnapshot().media.video.status).toBe("paused");
    reports[1]?.({ type: "play" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.getSnapshot().media.video.status).toBe("failed");
    session.dispatch({ type: "play-video", source: "button" });
    expect(session.getSnapshot().media.video.retrying).toBe(true);
    reports[2]?.({ type: "error", unsupported: true });
    expect(session.getSnapshot().media.video.status).toBe("unsupported");
    expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
      "ignored",
    );
    expect(create).toHaveBeenCalledTimes(3);
  } finally {
    session.close("unmount");
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  }
});

it("does not extend the progress deadline for repeated waiting events and counts playback progress after a backwards seek", async () => {
  vi.useFakeTimers();
  let report: ((event: VideoEvent) => void) | undefined;
  const session = createViewerController({
    acquire: () => () => {},
    video: {
      create(_url, next) {
        report = next;
        return { mount() {}, play: async () => {}, release() {} };
      },
    },
  }).open(entry(), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  try {
    session.dispatch({ type: "play-video", source: "button" });
    report?.({ type: "timeupdate", value: 60 });
    await vi.advanceTimersByTimeAsync(20_000);
    report?.({ type: "timeupdate", value: 5 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(session.getSnapshot().media.video.active).toBe(true);
    report?.({ type: "waiting" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.getSnapshot().media.video).toMatchObject({
      active: false,
      status: "failed",
    });
  } finally {
    session.close("unmount");
    vi.useRealTimers();
  }
});

it("does not activate a video from the click following a recognized canvas drag", () => {
  const create = vi.fn((_url: string) => ({
    mount() {},
    play: async () => {},
    release() {},
  }));
  const session = createViewerController({
    acquire: () => () => {},
    video: { create },
  }).open(entry(), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 0,
  });
  expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
    "ignored",
  );
  expect(create).not.toHaveBeenCalled();
  session.handleInput({ type: "consume" });
  expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
    "accepted",
  );
  session.close("unmount");
});

it("provides an explicit stop command that releases playback before another session action begins", () => {
  const release = vi.fn();
  const session = createViewerController({
    acquire: () => () => {},
    video: {
      create() {
        return { mount() {}, play: async () => {}, release };
      },
    },
  }).open(entry(), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  session.dispatch({ type: "play-video", source: "button" });
  expect(session.dispatch({ type: "stop-video", source: "slideshow" })).toBe(
    "accepted",
  );
  expect(release).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().media.video).toMatchObject({
    active: false,
    status: "idle",
  });
  expect(session.getSnapshot().media.resources.activeVideoPlayers).toBe(0);
  expect(session.dispatch({ type: "stop-video", source: "slideshow" })).toBe(
    "ignored",
  );
  session.close("unmount");
});

it("reserves canvas input for active and paused native playback, then restores image gestures at natural end", () => {
  let report: ((event: VideoEvent) => void) | undefined;
  const session = createViewerController({
    acquire: () => () => {},
    video: {
      create(_url, next) {
        report = next;
        return { mount() {}, play: async () => {}, release() {} };
      },
    },
  }).open(entry([video, { id: "image", paths: {} }]), video.id).session;
  if (!session) throw new Error("Viewer session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const press = {
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  } as const;
  session.dispatch({ type: "play-video", source: "button" });
  expect(session.handleInput(press)).toBe("ignored");
  report?.({ type: "pause" });
  expect(session.handleInput(press)).toBe("ignored");
  expect(session.dispatch({ type: "next", source: "button" })).toBe("accepted");
  session.dispatch({ type: "previous", source: "button" });
  session.dispatch({ type: "play-video", source: "button" });
  report?.({ type: "ended" });
  expect(session.handleInput(press)).toBe("accepted");
  session.handleInput({ type: "pointercancel", pointerId: 1 });
  session.close("unmount");
});
