import { afterEach, expect, it, vi } from "vitest";
import {
  type FilmstripFrame,
  type FilmstripTransition,
  filmstripItems,
} from "../src/viewer/filmstrip/layout";
import type { ImageMotionBoundary } from "../src/viewer/image/motion";
import {
  createViewerController,
  type ViewerSession,
} from "../src/viewer/session";

const sessions: ViewerSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.close("unmount");
  vi.useRealTimers();
});
async function open(totalCount = 4, widths?: readonly number[]) {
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
      images: Array.from({ length: Math.min(totalCount, 50) }, (_, index) => ({
        id: String(index + 1),
        paths: { thumbnail: `/t/${index}`, image: `/o/${index}` },
        visual_files: [
          {
            __typename: "ImageFile" as const,
            width: widths?.[index] ?? 800,
            height: 600,
          },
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

it.each([
  { native: false, widths: [1200, 450, 600, 900], direction: 1 },
  { native: true, widths: [1200, 450, 600, 900], direction: 1 },
  { native: false, widths: [1200, 450, 600, 900], direction: -1 },
  { native: true, widths: [1200, 450, 600, 900], direction: -1 },
])("keeps each thumbnail's own expansion after a main swipe commits: $native, $direction", async ({
  native,
  widths,
  direction,
}) => {
  const run = await open(4, widths);
  if (direction < 0) run.session.dispatch({ type: "next", source: "keyboard" });
  let frame: FilmstripFrame | undefined;
  let plan: FilmstripTransition | undefined;
  run.session.attachFilmstripDisplay({
    render(value) {
      frame = value;
    },
    animate: native
      ? (value) => {
          plan = value;
          return { currentTime: () => 0, cancel() {} };
        }
      : undefined,
  });
  if (native)
    run.session.attachMainSwipeDisplay({
      render() {},
      animate() {
        return { currentTime: () => 0, cancel() {} };
      },
    });
  const start = direction > 0 ? 300 : 100;
  const end = start - direction * 200;
  run.pointer("pointerdown", start);
  run.at(200);
  run.pointer("pointermove", end);
  run.frame(200);
  run.at(300);
  run.pointer("pointerup", end);
  expect(run.session.getSnapshot().position).toBe(direction > 0 ? 2 : 1);
  run.frame(340);
  const poses = native
    ? plan?.frames.map((value) => value.pose)
    : [frame?.pose];
  expect(poses?.length).toBeGreaterThan(0);
  for (const pose of poses ?? []) {
    if (!pose) throw new Error("Filmstrip pose was not presented");
    for (const shape of pose.shapes) {
      const ratio = (widths[shape.position - 1] ?? 450) / 600;
      const expansion = 46 * (Math.max(0.75, Math.min(16 / 9, ratio)) - 0.75);
      expect(shape.expansion).toBeCloseTo(expansion * shape.weight);
    }
  }
});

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
  expect(
    run.session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 240,
      deltaMode: 0,
    }),
  ).toBe("ignored");
  expect(run.session.getSnapshot().media.originalsPaused).toBe(false);
  run.frame(1500);
  expect(
    run.session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 80,
      deltaMode: 0,
    }),
  ).toBe("accepted");
  expect(run.session.getSnapshot().position).toBe(3);
  expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
  expect(run.session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "accepted",
  );
});

it("keeps unavailable neighboring media in the placeholder pose during a rotated and zoom-locked swipe", async () => {
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        url.endsWith("/b")
          ? new Promise<Response>(() => {})
          : new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,ready",
        width: 800,
        height: 600,
        release() {},
      }),
    },
  }).open(
    {
      listId: "placeholder-swipe",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      totalCount: 2,
      images: ["a", "b"].map((id) => ({
        id,
        paths: { thumbnail: `/t/${id}`, image: `/o/${id}` },
        visual_files: [{ width: 800, height: 600 }],
      })),
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  sessions.push(session);
  session.dispatch({
    type: "measure-canvas",
    width: 400,
    height: 800,
    source: "layout",
  });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.status).toBe("ready"),
  );
  session.dispatch({ type: "set-rotation", rotation: 90, source: "menu" });
  session.dispatch({ type: "toggle-zoom-lock", source: "menu" });
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 200,
    y: 400,
  });
  session.handleInput({
    type: "pointermove",
    pointerId: 1,
    pointerType: "touch",
    x: 100,
    y: 400,
  });
  expect(
    session.getSnapshot().mainSwipe.items.find((item) => item.position === 2),
  ).toMatchObject({
    imageId: "b",
    url: null,
    pose: null,
  });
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
    animate() {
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

it("directly repositions a two-image filmstrip only when the swipe crosses a real endpoint", async () => {
  const run = await open(2);
  let items: readonly import("../src/viewer/filmstrip/controller").FilmstripItem[] =
    [];
  run.session.attachFilmstripDisplay({
    render: (value) => {
      items = filmstripItems(value);
    },
  });
  const initial = items.map((item) => ({ ...item }));
  run.pointer("pointerdown", 0);
  run.at(200);
  run.pointer("pointermove", 100);
  run.frame(200);
  expect(items).toEqual(initial);
  run.at(300);
  run.pointer("pointerup", 100);
  expect(run.session.getSnapshot().position).toBe(2);
  expect(items.find((item) => item.position === 2)).toMatchObject({
    x: 169.33333333333334,
    y: -6,
  });
  run.frame(1500);
  const second = items.find((item) => item.position === 2)?.x ?? 0;
  run.pointer("pointerdown", 0);
  run.at(1700);
  run.pointer("pointermove", 100);
  run.frame(1700);
  expect(items.find((item) => item.position === 2)?.x).toBeGreaterThan(second);
  expect(items.find((item) => item.position === 1)?.y).toBeCloseTo(-1.5);
  run.at(1800);
  run.pointer("pointerup", 100);
  run.frame(3000);
  expect(run.session.getSnapshot().position).toBe(1);
});

it("retracts into panning without gaining opposite-side eligibility or a release flick", async () => {
  const run = await open();
  run.session.dispatch({ type: "actual-size", source: "menu" });
  run.pointer("pointerdown", 0, 0, 1, "mouse");
  run.pointer("pointermove", -200, 0, 1, "mouse");
  run.pointer("pointerup", -200, 0, 1, "mouse");
  run.pointer("pointerdown", 100);
  run.at(100);
  run.pointer("pointermove", 0);
  run.frame(100);
  run.at(150);
  run.pointer("pointermove", 120, 80);
  run.frame(150);
  run.at(180);
  run.pointer("pointerup", 180, 100);
  expect(run.session.getSnapshot().position).toBe(1);
  run.frame(1500);
  expect(run.session.getSnapshot().view.offset).toEqual({ x: -120, y: 100 });
  expect(run.session.getSnapshot().informationOpen).toBe(false);
});

it("keeps horizontal control against extra fingers, vertical motion and conflicting commands, then releases every frame", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const run = await open();
  run.pointer("pointerdown", 200);
  run.at(100);
  run.pointer("pointermove", 0);
  run.frame(100);
  expect(run.pointer("pointerdown", 50, 50, 2)).toBe("ignored");
  run.at(200);
  run.pointer("pointermove", 0, 300);
  run.frame(200);
  run.at(300);
  run.pointer("pointerup", 0, 300);
  expect(run.session.getSnapshot().position).toBe(2);
  const controls = run.session.getSnapshot().controlsVisible;
  run.pointer("pointerdown", 100);
  run.at(310);
  run.pointer("pointerup", 100);
  run.pointer("pointerdown", 100);
  run.at(320);
  run.pointer("pointerup", 100);
  expect(
    run.session.dispatch({
      type: "select-filmstrip",
      position: 3,
      source: "filmstrip",
    }),
  ).toBe("ignored");
  expect(run.session.dispatch({ type: "actual-size", source: "menu" })).toBe(
    "ignored",
  );
  expect(
    run.session.dispatch({
      type: "set-rotation",
      rotation: 90,
      source: "menu",
    }),
  ).toBe("ignored");
  expect(
    run.session.handleInput({ type: "wheel", x: 100, y: 100, deltaY: -100 }),
  ).toBe("ignored");
  run.pointer("pointerdown", 100);
  run.at(500);
  run.pointer("pointermove", 100, 200);
  run.at(600);
  run.pointer("pointerup", 100, 200);
  run.frame(1500);
  await vi.advanceTimersByTimeAsync(350);
  expect(run.session.getSnapshot()).toMatchObject({
    position: 2,
    controlsVisible: controls,
    informationOpen: false,
    mainSwipe: { active: false },
    view: { rotation: 0, offset: { x: 0, y: 0 } },
  });
  run.pointer("pointerdown", 100);
  run.at(1700);
  run.pointer("pointermove", 0);
  expect(run.frames.size).toBeGreaterThan(0);
  run.session.close("unmount");
  await run.session.whenClosed();
  expect(run.frames.size).toBe(0);
  expect(run.pointer("pointerup", 0)).toBe("ignored");
  expect(run.session.getSnapshot().mainSwipe.items).toHaveLength(0);
  expect(run.session.getSnapshot().media.mainImages).toHaveLength(0);
});

it("retains the actually visible panels when rapid takeover targets run ahead of the displayed track", async () => {
  const run = await open(80);
  let visible = 0;
  run.session.attachMainSwipeDisplay({
    render: (value) => {
      visible = value;
    },
  });
  let thumbnails: readonly import("../src/viewer/filmstrip/controller").FilmstripItem[] =
    [];
  run.session.attachFilmstripDisplay({
    render: (value) => {
      thumbnails = filmstripItems(value);
    },
  });
  for (let gesture = 0; gesture < 40; gesture++) {
    run.pointer("pointerdown", 100);
    run.at(100);
    run.pointer("pointermove", 0);
    run.frame(100);
    const panels = run.session
      .getSnapshot()
      .mainSwipe.items.map((item) => item.coordinate);
    expect(panels).toContain(Math.floor(visible));
    expect(panels).toContain(Math.ceil(visible));
    const mounted = run.session
      .getSnapshot()
      .filmstrip.items.map((item) => item.position);
    const visibleThumbnails = thumbnails.filter(
      (item) => item.x < 400 && item.x + item.width > 0,
    );
    for (const item of visibleThumbnails)
      expect(mounted).toContain(item.position);
    expect(mounted[0]).toBe(
      Math.max(1, (visibleThumbnails[0]?.position ?? 1) - 5),
    );
    expect(mounted.at(-1)).toBe(
      Math.min(80, (visibleThumbnails.at(-1)?.position ?? 80) + 5),
    );
    run.pointer("pointerup", 0);
    expect(
      run.session.getSnapshot().mainSwipe.items.length,
    ).toBeLessThanOrEqual(5);
    expect(run.session.getSnapshot().position).toBe(gesture + 2);
  }
  run.frame(2000);
  expect(run.session.getSnapshot().mainSwipe.items).toHaveLength(1);
});
