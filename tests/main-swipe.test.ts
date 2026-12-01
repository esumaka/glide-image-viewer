import { afterEach, expect, it, vi } from "vitest";
import type { ImageMotionBoundary } from "../src/image-motion";
import {
  createViewerController,
  type ViewerSession,
} from "../src/viewer-session";

const sessions: ViewerSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close("unmount");
  vi.useRealTimers();
});
async function open(totalCount = 4) {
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
      listId: "swipe",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      totalCount,
      images: Array.from({ length: totalCount }, (_, index) => ({
        id: String(index + 1),
        paths: { thumbnail: `/t/${index}`, image: `/o/${index}` },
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
    at(value: number) {
      time = value;
    },
    frame(value: number) {
      time = value;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
    },
    interrupt() {
      for (const listener of interruptions) listener();
    },
    reduce() {
      reduced = true;
      for (const listener of interruptions) listener();
    },
    pointer(
      type: "pointerdown" | "pointermove" | "pointerup",
      x: number,
      y = 0,
      pointerId = 1,
      pointerType: "touch" | "mouse" = "touch",
    ) {
      return session.handleInput({ type, pointerId, pointerType, x, y });
    },
  };
}

it("commits one main-image swipe at release while the shared track continues settling", async () => {
  const run = await open();
  run.pointer("pointerdown", 100);
  run.at(200);
  run.pointer("pointermove", 0);
  run.frame(200);
  expect(run.session.getSnapshot().position).toBe(1);
  run.at(300);
  run.pointer("pointerup", 0);
  expect(run.session.getSnapshot().position).toBe(2);
  expect(run.session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "ignored",
  );
  run.frame(1500);
  expect(run.session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "accepted",
  );
});

it("records edge-start eligibility at 8px but does not gain it after panning from 30px", async () => {
  const run = await open();
  run.session.dispatch({ type: "actual-size", source: "menu" });
  run.pointer("pointerdown", 0, 0, 1, "mouse");
  run.pointer("pointermove", -192, 0, 1, "mouse");
  run.pointer("pointerup", -192, 0, 1, "mouse");
  expect(run.session.getSnapshot().view.offset.x).toBe(-192);
  run.pointer("pointerdown", 0);
  run.at(200);
  run.pointer("pointermove", -100);
  run.at(300);
  run.pointer("pointerup", -100);
  expect(run.session.getSnapshot().position).toBe(2);
  run.frame(1500);
  run.session.dispatch({ type: "actual-size", source: "menu" });
  run.pointer("pointerdown", 0, 0, 1, "mouse");
  run.pointer("pointermove", -170, 0, 1, "mouse");
  run.pointer("pointerup", -170, 0, 1, "mouse");
  run.pointer("pointerdown", 0);
  run.at(1700);
  run.pointer("pointermove", -200);
  run.at(1800);
  run.pointer("pointerup", -200);
  expect(run.session.getSnapshot().position).toBe(2);
  expect(run.session.getSnapshot().view.offset.x).toBe(-200);
});

it("preserves the image pose when a reverse flick retracts a long swipe", async () => {
  const run = await open();
  run.session.dispatch({ type: "set-rotation", rotation: 90, source: "menu" });
  run.session.dispatch({ type: "actual-size", source: "menu" });
  run.pointer("pointerdown", 0, 0, 1, "mouse");
  run.pointer("pointermove", -100, 60, 1, "mouse");
  run.pointer("pointerup", -100, 60, 1, "mouse");
  const pose = run.session.getSnapshot().view;
  run.pointer("pointerdown", 100);
  run.at(200);
  run.pointer("pointermove", -60);
  run.at(230);
  run.pointer("pointermove", -40);
  run.at(260);
  run.pointer("pointerup", -20);
  expect(run.session.getSnapshot().position).toBe(1);
  run.frame(1500);
  expect(run.session.getSnapshot().view).toEqual(pose);
});

it("continues repeated swipes and immediate reverse takeover from the last displayed frame", async () => {
  const run = await open();
  const positions: number[] = [];
  run.session.attachMainSwipeDisplay({
    render: (position) => positions.push(position),
  });
  run.pointer("pointerdown", 100);
  run.at(200);
  run.pointer("pointermove", 0);
  run.frame(200);
  run.at(300);
  run.pointer("pointerup", 0);
  run.frame(350);
  const visible = positions.at(-1) ?? 0;
  run.at(370);
  run.pointer("pointerdown", 100);
  run.at(400);
  run.pointer("pointermove", 0);
  run.frame(400);
  expect(positions.at(-1)).toBeCloseTo(visible + 0.25);
  run.at(450);
  run.pointer("pointerup", 0);
  expect(run.session.getSnapshot().position).toBe(3);
  run.frame(500);
  const reverseStart = positions.at(-1) ?? 0;
  run.at(510);
  run.pointer("pointerdown", 0);
  run.at(550);
  run.pointer("pointermove", 100);
  run.frame(550);
  expect(positions.at(-1)).toBeCloseTo(reverseStart - 0.25);
  run.at(650);
  run.pointer("pointerup", 100);
  expect(run.session.getSnapshot().position).toBe(2);
  run.frame(2000);
  expect(positions.at(-1)).toBe(1);
  expect(run.session.getSnapshot().mainSwipe.items).toHaveLength(1);
});

it("cancels an uncommitted drag, settles a committed target and rejects residual events", async () => {
  const run = await open();
  run.pointer("pointerdown", 100);
  run.at(200);
  run.pointer("pointermove", 0);
  run.frame(200);
  run.session.handleInput({ type: "pointercancel", pointerId: 1 });
  expect(run.session.getSnapshot().position).toBe(1);
  expect(run.pointer("pointerup", -100)).toBe("ignored");
  run.pointer("pointerdown", 100);
  run.at(500);
  run.pointer("pointermove", 0);
  run.at(600);
  run.pointer("pointerup", 0);
  run.interrupt();
  expect(run.session.getSnapshot().position).toBe(2);
  expect(run.session.getSnapshot().mainSwipe.active).toBe(false);
  expect(run.frames.size).toBe(0);
});

it("loops manual swipes, leaves a single-image set alone and settles reduced motion immediately", async () => {
  const run = await open(2);
  run.reduce();
  run.pointer("pointerdown", 0);
  run.at(200);
  run.pointer("pointermove", 100);
  run.at(300);
  run.pointer("pointerup", 100);
  expect(run.session.getSnapshot()).toMatchObject({
    position: 2,
    notice: "wrap-end",
    mainSwipe: { active: false },
  });
  const single = await open(1);
  single.pointer("pointerdown", 100);
  single.at(200);
  single.pointer("pointermove", -100);
  single.at(300);
  single.pointer("pointerup", -100);
  expect(single.session.getSnapshot()).toMatchObject({
    position: 1,
    mainSwipe: { active: false },
  });
});

it("samples native takeover at its current time and invalidates the replaced completion", async () => {
  const run = await open();
  const positions: number[] = [];
  const completions: Array<() => void> = [];
  run.session.attachFilmstripDisplay({
    render() {},
    animateProgress() {
      return { currentTime: () => 100, cancel() {} };
    },
  });
  run.session.attachMainSwipeDisplay({
    render: (position) => positions.push(position),
    animate(_spring, finish) {
      completions.push(finish);
      return { currentTime: () => 100, cancel() {} };
    },
  });
  run.pointer("pointerdown", 100);
  run.at(200);
  run.pointer("pointermove", 0);
  run.frame(200);
  run.at(300);
  run.pointer("pointerup", 0);
  expect(completions).toHaveLength(1);
  run.pointer("pointerdown", 100);
  run.at(400);
  run.pointer("pointermove", 20);
  run.frame(400);
  expect(positions.at(-1)).toBeCloseTo(0.8577068025, 5);
  completions[0]?.();
  expect(run.session.getSnapshot().mainSwipe.active).toBe(true);
  run.session.handleInput({ type: "pointercancel", pointerId: 1 });
  expect(positions.at(-1)).toBe(1);
});
