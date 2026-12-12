import { afterEach, expect, it, vi } from "vitest";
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
async function open(totalCount = 4, viewportWidth = 390) {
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
    viewport: () => ({ width: viewportWidth, height: 844 }),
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

it("opens information from an eligible upward canvas drag without moving the main image", async () => {
  const run = await open();
  const pose = run.session.getSnapshot().view;
  run.pointer("pointerdown", 0, 0);
  run.at(300);
  run.pointer("pointermove", 0, -240);
  run.frame(300);
  expect(run.session.getSnapshot().view).toEqual(pose);
  run.at(500);
  run.pointer("pointerup", 0, -240);
  expect(run.session.getSnapshot().informationOpen).toBe(true);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(false);
});

it("closes a drawer after a slow handle drag beyond 0.22 of its height", async () => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  const handle = (
    type: "pointerdown" | "pointermove" | "pointerup",
    y: number,
  ) =>
    run.session.handleInformationInput({
      type,
      pointerId: 4,
      pointerType: "touch",
      x: 0,
      y,
    });
  handle("pointerdown", 0);
  run.at(1800);
  handle("pointermove", 97);
  run.at(2000);
  handle("pointerup", 97);
  expect(run.session.getSnapshot().informationOpen).toBe(false);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(false);
  run.frame(3500);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(true);
});

it("an outside single tap retracts the drawer before restoring the filmstrip without toggling controls", async () => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  vi.useFakeTimers();
  run.pointer("pointerdown", 0, 0);
  run.pointer("pointerup", 0, 0);
  vi.advanceTimersByTime(300);
  expect(run.session.getSnapshot().controlsVisible).toBe(true);
  expect(run.session.getSnapshot().informationOpen).toBe(false);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(false);
  run.frame(3000);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(true);
});

it("paints information dragging once per frame and flushes the release before choosing its target", async () => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachInformationDisplay({
    render: (position) => shown.push(position),
  });
  run.pointer("pointerdown", 0, 0);
  run.at(300);
  run.pointer("pointermove", 0, -180);
  run.at(320);
  run.pointer("pointermove", 0, -200);
  expect(shown).toEqual([0]);
  run.frame(320);
  expect(shown).toEqual([0, 200 / 420]);
  run.at(340);
  run.pointer("pointerup", 0, -220);
  expect(run.session.getSnapshot().informationOpen).toBe(true);
});

it("interrupts an uncommitted handle drag back to its stable drawer and accepts fresh main-image input", async () => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  run.session.handleInformationInput({
    type: "pointerdown",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  run.at(1800);
  run.session.handleInformationInput({
    type: "pointermove",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 140,
  });
  run.frame(1800);
  expect(run.session.handleInput({ type: "interrupt" })).toBe("accepted");
  expect(run.session.getSnapshot().information).toMatchObject({
    visible: true,
    dragging: false,
    settling: false,
  });
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "accepted",
  );
});

it.each([
  [
    "slow short drag",
    [
      [1800, 84],
      [2000, 84],
    ],
    true,
  ],
  [
    "short fast flick",
    [
      [1540, 42],
      [1550, 42],
    ],
    false,
  ],
  [
    "clear reverse",
    [
      [1600, 126],
      [1620, 84],
      [1630, 84],
    ],
    true,
  ],
] as const)("uses the shared handle release rule for a %s", async (_label, moves, expectedOpen) => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  run.session.handleInformationInput({
    type: "pointerdown",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  for (const [index, [time, y]] of moves.entries()) {
    run.at(time);
    run.session.handleInformationInput({
      type: index === moves.length - 1 ? "pointerup" : "pointermove",
      pointerId: 4,
      pointerType: "touch",
      x: 0,
      y,
    });
  }
  expect(run.session.getSnapshot().informationOpen).toBe(expectedOpen);
  run.frame(4000);
  expect(run.session.getSnapshot().information.visible).toBe(expectedOpen);
});

it.each([
  [
    "slow below half",
    [
      [300, -200],
      [500, -200],
    ],
    false,
  ],
  [
    "fast below half",
    [
      [40, -160],
      [50, -180],
    ],
    true,
  ],
  [
    "clear reverse",
    [
      [300, -250],
      [320, -180],
      [330, -180],
    ],
    false,
  ],
] as const)("projects 160ms ahead for an upward canvas %s", async (_label, moves, expectedOpen) => {
  const run = await open();
  run.pointer("pointerdown", 0, 0);
  for (const [index, [time, y]] of moves.entries()) {
    run.at(time);
    run.pointer(index === moves.length - 1 ? "pointerup" : "pointermove", 0, y);
  }
  expect(run.session.getSnapshot().informationOpen).toBe(expectedOpen);
});

it.each([
  [-150, -150],
  [150, -100],
])("keeps a tall main image panning when it starts at vertical offset %s", async (offset, expected) => {
  const run = await open();
  run.session.dispatch({ type: "actual-size", source: "menu" });
  run.pointer("pointerdown", 0, 0, 1, "mouse");
  run.pointer("pointermove", 0, offset, 1, "mouse");
  run.pointer("pointerup", 0, offset, 1, "mouse");
  run.pointer("pointerdown", 0, 0);
  run.at(300);
  run.pointer("pointermove", 0, -250);
  run.at(500);
  run.pointer("pointerup", 0, -250);
  expect(run.session.getSnapshot().informationOpen).toBe(false);
  expect(run.session.getSnapshot().view.offset.y).toBe(expected);
});

it("opens the desktop sidebar for wide-screen touch and applies the existing canvas geometry contract", async () => {
  const run = await open(4, 1440);
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  run.pointer("pointerdown", 0, 0);
  run.at(1800);
  run.pointer("pointermove", 0, -240);
  run.at(2000);
  run.pointer("pointerup", 0, -240);
  expect(run.session.getSnapshot().informationOpen).toBe(true);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(true);
  run.session.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 300,
    height: 300,
  });
  expect(run.session.getSnapshot().view.zoom).toBe(0.375);
});

it("keeps the main image available while the drawer settles and ignores added fingers during a recognized drawer drag", async () => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  expect(
    run.session.dispatch({
      type: "set-rotation",
      rotation: 90,
      source: "menu",
    }),
  ).toBe("accepted");
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "accepted",
  );
  expect(run.session.dispatch({ type: "next", source: "keyboard" })).toBe(
    "accepted",
  );
  run.frame(1500);
  run.session.handleInformationInput({
    type: "pointerdown",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  expect(run.pointer("pointerdown", 0, 0, 9)).toBe("ignored");
  expect(
    run.session.handleInformationInput({
      type: "pointerdown",
      pointerId: 9,
      pointerType: "touch",
      x: 0,
      y: 0,
    }),
  ).toBe("ignored");
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "ignored",
  );
  run.session.handleInformationInput({ type: "pointercancel", pointerId: 4 });
  expect(run.session.dispatch({ type: "zoom-in", source: "button" })).toBe(
    "accepted",
  );
});

it("retains follow-the-finger movement with reduced motion and immediately settles a released drawer", async () => {
  const run = await open();
  const shown: number[] = [];
  run.session.attachInformationDisplay({
    render: (position) => shown.push(position),
  });
  run.reduce();
  run.pointer("pointerdown", 0, 0);
  run.at(300);
  run.pointer("pointermove", 0, -240);
  run.frame(300);
  expect(shown.at(-1)).toBeCloseTo(240 / 420);
  run.at(500);
  run.pointer("pointerup", 0, -240);
  expect(shown.at(-1)).toBe(1);
  expect(run.session.getSnapshot().information.settling).toBe(false);
  expect(run.frames.size).toBe(0);
});

it("takes a native information spring from its displayed position and invalidates old completion after reversal and close", async () => {
  const run = await open();
  let clock = 0;
  const completions: Array<() => void> = [];
  const shown: number[] = [];
  let canceled = 0;
  run.session.attachInformationDisplay({
    render: (position) => shown.push(position),
    animate(_spring, finish) {
      completions.push(finish);
      return {
        currentTime: () => clock,
        cancel() {
          canceled++;
        },
      };
    },
  });
  run.session.dispatch({ type: "toggle-information", source: "button" });
  clock = 100;
  run.at(100);
  run.session.handleInformationInput({
    type: "pointerdown",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  const takeover = shown.at(-1) ?? 0;
  expect(takeover).toBeGreaterThan(0.4);
  expect(takeover).toBeLessThan(0.7);
  run.at(400);
  run.session.handleInformationInput({
    type: "pointermove",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 100,
  });
  run.frame(400);
  expect(shown.at(-1)).toBeCloseTo(takeover - 100 / 420);
  run.at(600);
  run.session.handleInformationInput({
    type: "pointerup",
    pointerId: 4,
    pointerType: "touch",
    x: 0,
    y: 100,
  });
  expect(run.session.getSnapshot().informationOpen).toBe(false);
  completions[0]?.();
  expect(run.session.getSnapshot().information.settling).toBe(true);
  run.session.close("unmount");
  completions[1]?.();
  expect(run.session.getSnapshot().status).toBe("closed");
  expect(run.frames.size).toBe(0);
  expect(canceled).toBe(2);
});

it("keeps a hidden filmstrip stopped during main-image swipes and restores the current item when the drawer fully retracts", async () => {
  const run = await open();
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.frame(1500);
  run.pointer("pointerdown", 0, 0);
  run.at(1800);
  run.pointer("pointermove", -120, 0);
  run.frame(1800);
  expect(run.session.getSnapshot().filmstrip.items).toEqual([]);
  run.at(2000);
  run.pointer("pointerup", -120, 0);
  run.frame(3500);
  run.session.dispatch({ type: "toggle-information", source: "button" });
  run.pointer("pointerdown", 0, 0);
  run.at(3800);
  run.pointer("pointermove", -120, 0);
  run.frame(5000);
  expect(run.session.getSnapshot().filmstrip.visible).toBe(true);
  expect(
    run.session
      .getSnapshot()
      .filmstrip.items.some(
        (item) => item.position === run.session.getSnapshot().position,
      ),
  ).toBe(true);
  run.session.handleInput({ type: "interrupt" });
});
