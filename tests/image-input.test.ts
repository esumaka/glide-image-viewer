import { afterEach, expect, it, vi } from "vitest";
import type {
  ImageMotionBoundary,
  ImagePresentation,
} from "../src/viewer/image/motion";
import {
  createViewerController,
  type ViewerSession,
} from "../src/viewer/session";

const sessions: ViewerSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close("unmount");
  vi.useRealTimers();
});

async function open(width = 320, height = 240, viewportWidth = 1280) {
  let time = 0;
  let nextFrame = 0;
  let reduced = false;
  const frames = new Map<number, () => void>();
  const interruptions = new Set<() => void>();
  const motion: ImageMotionBoundary = {
    now: () => time,
    requestFrame(callback) {
      frames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancelFrame(id) {
      frames.delete(id);
    },
    reducedMotion: () => reduced,
    subscribeInterruption(listener) {
      interruptions.add(listener);
      return () => {
        interruptions.delete(listener);
      };
    },
  };
  const controller = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: viewportWidth, height: 800 }),
    motion,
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
  const session = controller.open(
    {
      listId: "image-input",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      totalCount: 2,
      images: ["a", "b"].map((id) => ({
        id,
        paths: { thumbnail: `/${id}`, image: `/${id}` },
        visual_files: [{ __typename: "ImageFile", width: 640, height: 480 }],
      })),
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  sessions.push(session);
  session.dispatch({ type: "measure-canvas", source: "layout", width, height });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.status).toBe("ready"),
  );
  const rendered: Array<ImagePresentation | null> = [];
  session.attachImageDisplay({ render: (pose) => rendered.push(pose) });
  return {
    session,
    rendered,
    frames,
    interruptions,
    frame(now: number) {
      time = now;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
    },
    at(now: number) {
      time = now;
    },
    reduce() {
      reduced = true;
      for (const listener of interruptions) listener();
    },
    interrupt() {
      for (const listener of interruptions) listener();
    },
  };
}

it("zooms at the wheel pointer from the latest target and clamps directional steps", async () => {
  const { session, frame, rendered } = await open();
  session.handleInput({ type: "wheel", deltaY: -100, x: 80, y: 40 });
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.6,
    offset: { x: -16, y: -8 },
  });
  session.handleInput({ type: "wheel", deltaY: -1, x: 80, y: 40 });
  expect(session.getSnapshot().view.zoom).toBe(0.7);
  frame(180);
  expect(rendered.at(-1)?.zoom).toBe(0.7);
  for (let index = 0; index < 30; index++)
    session.handleInput({ type: "wheel", deltaY: 1, x: 80, y: 40 });
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.5,
    offset: { x: 0, y: 0 },
  });
});

it("delays a single tap for 300ms and lets a nearby second tap zoom without hiding controls", async () => {
  const { session, at } = await open();
  vi.useFakeTimers();
  const tap = (x: number, y: number) => {
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "mouse",
      x,
      y,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "mouse",
      x,
      y,
    });
  };
  tap(80, 40);
  await vi.advanceTimersByTimeAsync(299);
  expect(session.getSnapshot().controlsVisible).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().controlsVisible).toBe(false);
  tap(80, 40);
  at(200);
  await vi.advanceTimersByTimeAsync(200);
  tap(104, 40);
  expect(session.getSnapshot()).toMatchObject({
    controlsVisible: false,
    view: { zoom: 1, offset: { x: -104, y: -40 } },
  });
  await vi.advanceTimersByTimeAsync(400);
  expect(session.getSnapshot().controlsVisible).toBe(false);
  tap(0, 0);
  at(400);
  tap(0, 0);
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.5,
    offset: { x: 0, y: 0 },
  });
});

it("recognizes diagonal dragging, pans both axes within boundaries, and drops conflicting commands without mouse inertia", async () => {
  const { session, frame, rendered, frames } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  vi.useFakeTimers();
  session.handleInput({
    type: "pointerdown",
    pointerId: 7,
    pointerType: "mouse",
    x: 0,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 7,
    pointerType: "mouse",
    x: 6,
    y: 6,
  });
  frame(190);
  expect(session.getSnapshot().view.offset).toEqual({ x: 0, y: 0 });
  session.handleInput({
    type: "pointermove",
    pointerId: 7,
    pointerType: "mouse",
    x: 12,
    y: 12,
  });
  expect(session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "ignored",
  );
  expect(session.handleInput({ type: "wheel", deltaY: -1, x: 0, y: 0 })).toBe(
    "ignored",
  );
  frame(200);
  expect(rendered.at(-1)?.offset).toEqual({ x: 12, y: 12 });
  let notifications = 0;
  session.subscribe(() => notifications++);
  session.handleInput({
    type: "pointermove",
    pointerId: 7,
    pointerType: "mouse",
    x: 60,
    y: 40,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 7,
    pointerType: "mouse",
    x: 300,
    y: 80,
  });
  frame(216);
  expect(session.getSnapshot().view.offset).toEqual({ x: 160, y: 80 });
  expect(rendered.at(-1)?.offset).toEqual({ x: 160, y: 80 });
  expect(notifications).toBe(0);
  session.handleInput({
    type: "pointerup",
    pointerId: 7,
    pointerType: "mouse",
    x: 300,
    y: 80,
  });
  expect(frames.size).toBe(0);
  await vi.advanceTimersByTimeAsync(500);
  expect(session.getSnapshot()).toMatchObject({
    image: { id: "a" },
    controlsVisible: true,
    view: { offset: { x: 160, y: 80 } },
  });
});

it("pinches continuously about a moving midpoint and resets the remaining finger without clicks or inherited velocity", async () => {
  const { session, frame, at, frames } = await open();
  vi.useFakeTimers();
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: -40,
    y: 0,
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 2,
    pointerType: "touch",
    x: 40,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 2,
    pointerType: "touch",
    x: 160,
    y: 0,
  });
  frame(40);
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 1.25,
    offset: { x: 60, y: 0 },
    feedback: null,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 2,
    pointerType: "touch",
    x: 160,
    y: 0,
  });
  at(100);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: -30,
    y: 20,
  });
  frame(100);
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 1.25,
    offset: { x: 70, y: 20 },
  });
  at(250);
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: -30,
    y: 20,
  });
  expect(frames.size).toBe(0);
  await vi.advanceTimersByTimeAsync(600);
  expect(session.getSnapshot().controlsVisible).toBe(true);
  expect(session.getSnapshot().position).toBe(1);
});

it("applies 3 per second touch damping, keeps motion along a reached edge, and stops it on a fresh press", async () => {
  const { session, frame, at, frames } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  at(200);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(220);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 16,
    y: 6,
  });
  frame(220);
  at(240);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 32,
    y: 12,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 32,
    y: 12,
  });
  frame(340);
  expect(session.getSnapshot().view.offset.x).toBeCloseTo(101.115141);
  expect(session.getSnapshot().view.offset.y).toBeCloseTo(37.918178);
  frame(540);
  expect(session.getSnapshot().view.offset.x).toBe(160);
  expect(session.getSnapshot().view.offset.y).toBeCloseTo(71.343034);
  frame(740);
  expect(session.getSnapshot().view.offset.x).toBe(160);
  expect(session.getSnapshot().view.offset.y).toBeCloseTo(89.686984);
  session.handleInput({
    type: "pointerdown",
    pointerId: 2,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  const stopped = session.getSnapshot().view.offset;
  frame(1200);
  expect(session.getSnapshot().view.offset).toEqual(stopped);
  expect(frames.size).toBe(0);
  expect(session.getSnapshot().position).toBe(1);
});

it.each([
  "pointercancel",
  "lostpointercapture",
  "background",
  "resize",
  "reduced-motion",
] as const)("preserves a legal pose and prevents late input or new inertia after %s", async (reason) => {
  const { session, at, frame, frames, interrupt, reduce } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  vi.useFakeTimers();
  at(200);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(220);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 40,
    y: 20,
  });
  if (reason === "background") interrupt();
  else if (reason === "resize")
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 300,
      height: 240,
    });
  else if (reason === "reduced-motion") reduce();
  else session.handleInput({ type: reason, pointerId: 1 });
  const pose = session.getSnapshot().view;
  expect(pose.offset.x).toBeGreaterThan(0);
  expect(frames.size).toBe(0);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 140,
    y: 120,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 140,
    y: 120,
  });
  frame(400);
  await vi.advanceTimersByTimeAsync(500);
  expect(session.getSnapshot().view).toEqual(pose);
  expect(session.getSnapshot().controlsVisible).toBe(true);
});

it("clamps pinch translation once after preserving the original midpoint content", async () => {
  const { session, frame } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  session.handleInput({
    type: "pointerdown",
    pointerId: 8,
    pointerType: "mouse",
    x: 0,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 8,
    pointerType: "mouse",
    x: 160,
    y: 0,
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 40,
    y: 0,
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 2,
    pointerType: "touch",
    x: 120,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: -50,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 2,
    pointerType: "touch",
    x: 10,
    y: 0,
  });
  frame(200);
  expect(session.getSnapshot().view).toMatchObject({
    zoom: 0.75,
    offset: { x: 40, y: 0 },
  });
});

it("starts a fresh 300ms window when a second tap lies beyond 24 CSS pixels", async () => {
  const { session, at } = await open();
  vi.useFakeTimers();
  const tap = (x: number) => {
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "touch",
      x,
      y: 0,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "touch",
      x,
      y: 0,
    });
  };
  tap(0);
  at(200);
  await vi.advanceTimersByTimeAsync(200);
  tap(25);
  await vi.advanceTimersByTimeAsync(299);
  expect(session.getSnapshot().controlsVisible).toBe(true);
  expect(session.getSnapshot().view.zoom).toBe(0.5);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.getSnapshot().controlsVisible).toBe(false);
});

it("cancels pending canvas clicks when a control consumes a new press", async () => {
  const { session } = await open();
  vi.useFakeTimers();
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
  expect(session.handleInput({ type: "consume" })).toBe("accepted");
  await vi.advanceTimersByTimeAsync(500);
  expect(session.getSnapshot().controlsVisible).toBe(true);
});

it("releases all input callbacks on close and rejects a late inertia callback", async () => {
  const { session, frame, at, frames, interruptions } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  at(200);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(220);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  const late = [...frames.values()];
  expect(late.length).toBeGreaterThan(0);
  session.close("unmount");
  const closedPose = session.getSnapshot().view;
  at(300);
  for (const callback of late) callback();
  expect(session.getSnapshot().view).toEqual(closedPose);
  expect(frames.size).toBe(0);
  expect(interruptions.size).toBe(0);
  expect(session.handleInput({ type: "wheel", deltaY: -1, x: 0, y: 0 })).toBe(
    "ignored",
  );
});

it("invalidates a stopped inertia callback before a new manual zoom can take ownership", async () => {
  const { session, frame, at, frames } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  at(200);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(220);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  const late = [...frames.values()];
  session.dispatch({ type: "zoom-in", source: "button" });
  const nextPose = session.getSnapshot().view;
  at(300);
  for (const callback of late) callback();
  expect(session.getSnapshot().view).toEqual(nextPose);
});

it("does not turn multiple touches on a placeholder into a delayed single click", async () => {
  const { session } = await open(0, 0);
  vi.useFakeTimers();
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: -40,
    y: 0,
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 2,
    pointerType: "touch",
    x: 40,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: -40,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 2,
    pointerType: "touch",
    x: 40,
    y: 0,
  });
  await vi.advanceTimersByTimeAsync(600);
  expect(session.getSnapshot().controlsVisible).toBe(true);
});

it("keeps reduced-motion dragging direct and omits release inertia", async () => {
  const { session, reduce, frame, at, frames } = await open();
  reduce();
  session.dispatch({ type: "actual-size", source: "button" });
  at(100);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(120);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 40,
    y: 20,
  });
  frame(120);
  expect(session.getSnapshot().view.offset).toEqual({ x: 40, y: 20 });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 40,
    y: 20,
  });
  expect(frames.size).toBe(0);
});

it("dismisses a mobile drawer with an outside tap before changing control visibility", async () => {
  const { session } = await open(320, 240, 390);
  vi.useFakeTimers();
  session.dispatch({ type: "toggle-information", source: "button" });
  const tap = () => {
    session.handleInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "touch",
      x: 0,
      y: 0,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "touch",
      x: 0,
      y: 0,
    });
  };
  tap();
  await vi.advanceTimersByTimeAsync(300);
  expect(session.getSnapshot()).toMatchObject({
    informationOpen: false,
    controlsVisible: true,
  });
  tap();
  await vi.advanceTimersByTimeAsync(300);
  expect(session.getSnapshot()).toMatchObject({
    informationOpen: false,
    controlsVisible: false,
  });
  session.close("unmount");
  expect(vi.getTimerCount()).toBe(0);
});

it("uses the default-relative 0.1 percent double-tap tolerance rather than a rounded zoom label", async () => {
  const { session, frame } = await open();
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: -50,
    y: 0,
  });
  session.handleInput({
    type: "pointerdown",
    pointerId: 2,
    pointerType: "touch",
    x: 50,
    y: 0,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 2,
    pointerType: "touch",
    x: 50.08,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 2,
    pointerType: "touch",
    x: 50.08,
    y: 0,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: -50,
    y: 0,
  });
  frame(100);
  expect(session.getSnapshot().view.zoom).toBeCloseTo(0.5004);
  for (let index = 0; index < 2; index++) {
    session.handleInput({
      type: "pointerdown",
      pointerId: 3,
      pointerType: "mouse",
      x: 0,
      y: 0,
    });
    session.handleInput({
      type: "pointerup",
      pointerId: 3,
      pointerType: "mouse",
      x: 0,
      y: 0,
    });
  }
  expect(session.getSnapshot().view.zoom).toBe(1);
});

it("stops pan inertia before selecting another image and cannot apply an old callback to the new image", async () => {
  const { session, frame, at, frames } = await open();
  session.dispatch({ type: "actual-size", source: "button" });
  frame(180);
  at(200);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  at(220);
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  session.handleInput({
    type: "pointerup",
    pointerId: 1,
    pointerType: "touch",
    x: 20,
    y: 10,
  });
  const late = [...frames.values()];
  expect(session.dispatch({ type: "next", source: "button" })).toBe("accepted");
  await vi.waitFor(() => expect(session.getSnapshot().view.enabled).toBe(true));
  at(300);
  for (const callback of late) callback();
  expect(session.getSnapshot()).toMatchObject({
    image: { id: "b" },
    view: { zoom: 0.5, offset: { x: 0, y: 0 } },
  });
  expect(frames.size).toBe(0);
});
