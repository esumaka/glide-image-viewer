import { afterEach, expect, it, vi } from "vitest";
import type { ImageMotionBoundary } from "../src/viewer/image/motion";
import type { VideoEvent } from "../src/viewer/media/native-video";
import {
  createViewerController,
  type ViewerSession,
} from "../src/viewer/session";

const sessions: ViewerSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close("unmount");
  vi.useRealTimers();
});

async function open(totalCount = 1) {
  let time = 0;
  let sequence = 0;
  let reduced = false;
  const frames = new Map<number, () => void>();
  const interruptions = new Set<() => void>();
  const motion: ImageMotionBoundary = {
    now: () => time,
    reducedMotion: () => reduced,
    requestFrame(callback) {
      frames.set(++sequence, callback);
      return sequence;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
    subscribeInterruption(listener) {
      interruptions.add(listener);
      return () => {
        interruptions.delete(listener);
      };
    },
  };
  const session = createViewerController({
    acquire: () => () => {},
    motion,
    viewport: () => ({ width: 390, height: 844 }),
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 800,
        height: 600,
        release() {},
      }),
    },
  }).open(
    {
      listId: "pull-down",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      totalCount,
      images: Array.from({ length: totalCount }, (_, index) => ({
        id: String(index + 1),
        paths: { thumbnail: `/t/${index + 1}`, image: `/o/${index + 1}` },
        visual_files: [
          { __typename: "ImageFile" as const, width: 800, height: 600 },
        ],
      })),
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  sessions.push(session);
  session.dispatch({
    type: "measure-canvas",
    width: 400,
    height: 300,
    source: "layout",
  });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.status).toBe("ready"),
  );
  return {
    session,
    frames,
    interrupt() {
      for (const listener of interruptions) listener();
    },
    reduce() {
      reduced = true;
      for (const listener of interruptions) listener();
    },
    at(value: number) {
      time = value;
    },
    frame(value: number) {
      time = value;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
    pointer(
      type: "pointerdown" | "pointermove" | "pointerup",
      y: number,
      pointerType: "touch" | "mouse" = "touch",
    ) {
      return session.handleInput({
        type,
        pointerId: 1,
        pointerType,
        x: 0,
        y,
      });
    },
  };
}

it("commits an eligible pull-down at 0.30 canvas widths and finishes the exit", async () => {
  const run = await open();
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 120);
  run.frame(300);
  run.at(500);
  run.pointer("pointerup", 120);
  expect(run.session.getSnapshot().status).toBe("closing");
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "ignored",
  );
  run.frame(2000);
  expect(run.session.getSnapshot().status).toBe("closed");
});

it("retracts a threshold-length pull-down when the release is clearly reversing", async () => {
  const run = await open();
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 140);
  run.at(350);
  run.pointer("pointermove", 120);
  run.at(360);
  run.pointer("pointerup", 120);
  expect(run.session.getSnapshot().status).toBe("open");
  run.frame(2000);
  expect(run.session.getSnapshot().status).toBe("open");
});

it("presents one shared pull-down progress per frame using the whole window height", async () => {
  const run = await open();
  const shown: number[] = [];
  const pose = run.session.getSnapshot().view;
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 100);
  run.at(320);
  run.pointer("pointermove", 211);
  expect(shown).toEqual([0]);
  run.frame(320);
  expect(shown).toEqual([0, 0.25]);
  expect(run.session.getSnapshot().view).toEqual(pose);
  run.at(340);
  run.pointer("pointermove", 844);
  run.frame(340);
  expect(shown.at(-1)).toBe(1);
});

it("allows only another pull-down to take over the current retracting pose", async () => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 84.4);
  run.at(500);
  run.pointer("pointerup", 84.4);
  run.frame(540);
  const retracting = shown.at(-1) ?? 0;
  expect(retracting).toBeGreaterThan(0);
  expect(retracting).toBeLessThan(0.1);
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "ignored",
  );
  run.pointer("pointerdown", 100);
  run.at(580);
  run.pointer("pointermove", 120);
  run.frame(580);
  expect(shown.at(-1)).toBeCloseTo(retracting + 20 / 844, 8);
  expect(run.session.getSnapshot().status).toBe("open");
});

it.each([
  "pointermove",
  "pointerup",
] as const)("closes immediately upon reaching the distance threshold with reduced motion on %s", async (type) => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.reduce();
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 119);
  run.frame(300);
  expect(run.session.getSnapshot().status).toBe("open");
  expect(shown.at(-1)).toBeCloseTo(119 / 844, 8);
  run.at(320);
  run.pointer(type, 120);
  expect(run.session.getSnapshot().status).toBe("closed");
  expect(run.frames.size).toBe(0);
  expect(run.pointer("pointerup", 120)).toBe("ignored");
});

it("keeps the displayed main image until a button exit finishes and releases it afterward", async () => {
  const run = await open();
  const before = run.session.getSnapshot();
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.session.close("button");
  expect(run.session.getSnapshot()).toMatchObject({
    status: "closing",
    media: { url: before.media.url, resources: { pendingRequests: 0 } },
    mainSwipe: { items: before.mainSwipe.items },
  });
  run.frame(40);
  expect(shown.at(-1)).toBeGreaterThan(0);
  run.frame(2000);
  expect(run.session.getSnapshot()).toMatchObject({
    status: "closed",
    media: {
      url: null,
      resources: {
        thumbnailBytes: 0,
        thumbnailDecodedBytes: 0,
        retainedOriginals: 0,
      },
    },
    mainSwipe: { items: [] },
  });
  expect(run.frames.size).toBe(0);
});

it("finishes an already committed exit on a system interruption", async () => {
  const run = await open();
  run.session.attachCloseDisplay({ render() {} });
  run.session.close("button");
  expect(run.session.getSnapshot().status).toBe("closing");
  run.interrupt();
  expect(run.session.getSnapshot().status).toBe("closed");
  expect(run.frames.size).toBe(0);
});

it("retains only the main image original while visible thumbnails finish the exit", async () => {
  const run = await open(3);
  await vi.waitFor(() =>
    expect(run.session.getSnapshot().media.resources.retainedOriginals).toBe(3),
  );
  run.session.attachCloseDisplay({ render() {} });
  run.session.close("button");
  expect(run.session.getSnapshot()).toMatchObject({
    status: "closing",
    filmstrip: { visible: true },
    media: { resources: { retainedOriginals: 1, cachedThumbnails: 3 } },
  });
  run.frame(2000);
  expect(run.session.getSnapshot().media.resources).toMatchObject({
    retainedOriginals: 0,
    cachedThumbnails: 0,
  });
});

it.each([
  20, 300,
])("does not close for a short 119.999px pull-down released after %sms", async (elapsed) => {
  const run = await open();
  run.pointer("pointerdown", 0);
  run.at(elapsed);
  run.pointer("pointerup", 119.999);
  expect(run.session.getSnapshot().status).toBe("open");
  run.frame(2000);
  expect(run.session.getSnapshot().status).toBe("open");
});

it.each([
  -1, 1,
])("keeps a vertically pannable image in pan from edge %s even after reaching the other edge", async (direction) => {
  const run = await open();
  run.session.dispatch({ type: "actual-size", source: "button" });
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", direction * 500);
  run.at(500);
  run.pointer("pointerup", direction * 500);
  run.interrupt();
  expect(run.session.getSnapshot().view.offset.y).toBe(direction * 150);
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.pointer("pointerdown", 0);
  run.at(800);
  run.pointer("pointermove", 1000);
  run.at(1000);
  run.pointer("pointerup", 1000);
  expect(run.session.getSnapshot().status).toBe("open");
  expect(run.session.getSnapshot().view.offset.y).toBe(150);
  expect(shown).toEqual([0]);
});

it("does not turn a mouse drag into a close", async () => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.pointer("pointerdown", 0, "mouse");
  run.at(300);
  run.pointer("pointerup", 1000, "mouse");
  expect(run.session.getSnapshot().status).toBe("open");
  expect(shown).toEqual([0]);
});

it("cancels an unreleased pull-down without committing and ignores its residual pointer", async () => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachCloseDisplay({
    render: (progress) => shown.push(progress),
  });
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 200);
  run.frame(300);
  expect(shown.at(-1)).toBeGreaterThan(0);
  run.session.handleInput({ type: "pointercancel", pointerId: 1 });
  expect(run.session.getSnapshot().status).toBe("open");
  expect(shown.at(-1)).toBe(0);
  expect(run.pointer("pointerup", 200)).toBe("ignored");
  expect(run.frames.size).toBe(0);
});

it.each([
  "unmount",
  "error",
] as const)("cleans an exit immediately on %s and ignores its old animation callback", async (reason) => {
  const run = await open();
  let finish: (() => void) | undefined;
  run.session.attachCloseDisplay({
    render() {},
    animate(_spring, done) {
      finish = done;
      return { currentTime: () => 0, cancel() {} };
    },
  });
  run.session.close("button");
  expect(run.session.getSnapshot().status).toBe("closing");
  run.session.close(reason);
  expect(run.session.getSnapshot().status).toBe("closed");
  finish?.();
  expect(run.session.getSnapshot().media.resources).toMatchObject({
    pendingRequests: 0,
    cachedThumbnails: 0,
    retainedOriginals: 0,
  });
  expect(run.frames.size).toBe(0);
});

it("rejects extra fingers during a pull-down and cannot rescue a committed close", async () => {
  const run = await open();
  run.pointer("pointerdown", 0);
  run.at(300);
  run.pointer("pointermove", 100);
  expect(
    run.session.handleInput({
      type: "pointerdown",
      pointerId: 2,
      pointerType: "touch",
      x: 20,
      y: 100,
    }),
  ).toBe("ignored");
  run.at(500);
  run.pointer("pointerup", 120);
  expect(run.session.getSnapshot().status).toBe("closing");
  expect(run.pointer("pointerdown", 200)).toBe("ignored");
  expect(run.pointer("pointermove", 0)).toBe("ignored");
  run.frame(2000);
  expect(run.session.getSnapshot().status).toBe("closed");
});

it("stops a native video and its timer as soon as the shared exit commits", () => {
  vi.useFakeTimers();
  let time = 0;
  let frame: (() => void) | undefined;
  let report: ((event: VideoEvent) => void) | undefined;
  let released = 0;
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => time,
      reducedMotion: () => false,
      requestFrame(callback) {
        frame = callback;
        return 1;
      },
      cancelFrame() {
        frame = undefined;
      },
    },
    video: {
      create(_url, listener) {
        report = listener;
        return {
          mount() {},
          play: async () => {},
          release() {
            released++;
          },
        };
      },
    },
  }).open(
    {
      listId: "video-exit",
      generation: 1,
      kind: "images",
      totalCount: 1,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        {
          id: "video",
          paths: { image: "/original.mp4" },
          visual_files: [
            {
              __typename: "VideoFile",
              width: 640,
              height: 360,
              video_codec: "h264",
            },
          ],
        },
      ],
    },
    "video",
  ).session;
  if (!session) throw new Error("Session did not open");
  sessions.push(session);
  session.attachCloseDisplay({ render() {} });
  expect(session.dispatch({ type: "play-video", source: "button" })).toBe(
    "accepted",
  );
  expect(vi.getTimerCount()).toBe(1);
  session.close("button");
  expect(session.getSnapshot()).toMatchObject({
    status: "closing",
    media: { video: { active: false }, resources: { activeVideoPlayers: 0 } },
  });
  expect(released).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
  report?.({ type: "playing" });
  expect(session.getSnapshot().media.video.active).toBe(false);
  time = 2000;
  frame?.();
  expect(session.getSnapshot().status).toBe("closed");
});
