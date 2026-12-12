import { expect, it, vi } from "vitest";
import type {
  FilmstripDisplayTarget,
  FilmstripItem,
} from "../src/viewer/filmstrip/controller";
import {
  filmstripItem,
  filmstripItems,
  sampleFilmstrip,
} from "../src/viewer/filmstrip/layout";
import {
  createViewerController,
  type EntrySnapshot,
  type ImageDataBoundary,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "touch",
  generation: 1,
  kind: "images",
  totalCount: 100,
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
  images: Array.from({ length: 50 }, (_, index) => ({
    id: String(index + 1),
    title: `Image ${index + 1}`,
    paths: {},
    visual_files: [{ width: 1600, height: 900 }],
  })),
};

it("keeps an original-only main image and its pose when tapping the selected thumbnail", async () => {
  const images = ["a", "b"].map((id) => ({
    id,
    paths: { thumbnail: `/thumbnail/${id}`, image: `/original/${id}` },
    visual_files: [{ width: 800, height: 600 }],
  }));
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) => {
        if (url.startsWith("/thumbnail/")) throw new Error("Thumbnail failed");
        return new Response(new Uint8Array([1]));
      },
      decode: async () => ({
        url: "data:image/test,original",
        width: 800,
        height: 600,
        release() {},
      }),
    },
  }).open({ ...entry, images, totalCount: 2 }, "a").session;
  if (!session) throw new Error("Session did not open");
  try {
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 400,
      height: 800,
    });
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.display).toBe("original"),
    );
    session.dispatch({
      type: "actual-size",
      source: "menu",
      anchor: { x: 100, y: 0 },
    });
    const before = session.getSnapshot().view;
    expect(before).toMatchObject({ zoom: 1, offset: { x: -100, y: 0 } });
    vi.useFakeTimers();
    session.handleFilmstripInput({
      type: "pointerdown",
      pointerId: 1,
      pointerType: "touch",
      x: 200,
      y: 0,
    });
    expect(session.getSnapshot().media).toMatchObject({
      display: "original",
      originalsPaused: false,
    });
    session.handleFilmstripInput({
      type: "pointerup",
      pointerId: 1,
      pointerType: "touch",
      x: 200,
      y: 0,
    });
    expect(
      session.dispatch({
        type: "select-filmstrip",
        position: 1,
        source: "filmstrip",
      }),
    ).toBe("ignored");
    await vi.advanceTimersByTimeAsync(251);
    expect(session.getSnapshot().view).toEqual(before);
  } finally {
    session.close("unmount");
    vi.useRealTimers();
  }
});

function open(reduced = false, data?: ImageDataBoundary) {
  let now = 0;
  let id = 0;
  const frames = new Map<number, () => void>();
  const interruptions = new Set<() => void>();
  const session = createViewerController({
    acquire: () => () => {},
    data,
    viewport: () => ({ width: 1024, height: 800 }),
    motion: {
      now: () => now,
      reducedMotion: () => reduced,
      requestFrame: (callback) => {
        frames.set(++id, callback);
        return id;
      },
      cancelFrame: (frame) => {
        frames.delete(frame);
      },
      subscribeInterruption(listener) {
        interruptions.add(listener);
        return () => {
          interruptions.delete(listener);
        };
      },
    },
  }).open(entry, "20").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  let rendered: readonly FilmstripItem[] = [];
  session.attachFilmstripDisplay({
    render: (items) => {
      rendered = filmstripItems(items);
    },
  });
  return {
    session,
    frames,
    rendered: () => rendered,
    interrupt() {
      for (const listener of interruptions) listener();
    },
    advance(time: number) {
      now += time;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback();
    },
    pointer(
      type: "pointerdown" | "pointermove" | "pointerup",
      x: number,
      pointerId = 1,
    ) {
      return session.handleFilmstripInput({
        type,
        pointerId,
        pointerType: "touch",
        x,
        y: 0,
      });
    },
  };
}

it("selects the nearest filmstrip center immediately, retains equal-distance selection, and narrows while following the finger", () => {
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(false);
    run.advance(20);
    run.pointer("pointermove", -25);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    expect(run.session.getSnapshot().position).toBe(20);
    run.advance(20);
    run.pointer("pointermove", -26);
    expect(run.session.getSnapshot()).toMatchObject({
      position: 21,
      image: { id: "21" },
      mainSwipe: { active: false },
    });
    run.advance(350);
    expect(
      run.rendered().every((item) => item.width === 42 && item.y === 0),
    ).toBe(true);
    expect(run.rendered().find((item) => item.position === 21)?.x).toBe(403);
    run.pointer("pointermove", -25);
    expect(run.session.getSnapshot().position).toBe(21);
    run.pointer("pointermove", 0);
    expect(run.session.getSnapshot().position).toBe(20);
  } finally {
    run.session.close("unmount");
  }
  expect(run.frames.size).toBe(0);
});

it("keeps every filmstrip item equally opaque during dragging and inertia while selection still follows the nearest center", () => {
  const run = open();
  const normalOpacity = run
    .rendered()
    .find((item) => item.position === 19)?.opacity;
  const expectUniformOpacity = () => {
    expect(run.rendered().length).toBeGreaterThan(1);
    expect(run.rendered().every((item) => item.opacity === normalOpacity)).toBe(
      true,
    );
  };
  try {
    expect(run.rendered().find((item) => item.position === 20)?.opacity).toBe(
      1,
    );
    run.pointer("pointerdown", 0);
    run.advance(100);
    expect(run.rendered().find((item) => item.position === 20)?.opacity).toBe(
      1,
    );
    run.pointer("pointermove", -10);
    run.advance(16);
    expect(run.session.getSnapshot().position).toBe(20);
    expectUniformOpacity();
    run.advance(84);
    run.pointer("pointermove", -50);
    run.advance(16);
    expect(run.session.getSnapshot()).toMatchObject({
      position: 21,
      image: { id: "21", title: "Image 21" },
    });
    expectUniformOpacity();
    expect(
      run.rendered().find((item) => item.position === 20)?.width,
    ).toBeGreaterThan(42);
    run.advance(334);
    run.pointer("pointermove", -100);
    run.advance(16);
    expect(run.session.getSnapshot().position).toBe(22);
    expectUniformOpacity();
    run.pointer("pointerup", -100);
    run.advance(100);
    expectUniformOpacity();
    run.advance(500);
    expect(run.session.getSnapshot()).toMatchObject({
      position: 23,
      image: { id: "23", title: "Image 23" },
    });
    run.advance(350);
    expect(run.rendered().find((item) => item.position === 23)).toMatchObject({
      opacity: 1,
      y: -8,
    });
    expect(
      run
        .rendered()
        .filter((item) => item.position !== 23)
        .every((item) => item.opacity === normalOpacity),
    ).toBe(true);
  } finally {
    run.session.close("unmount");
  }
});

it("predicts damped touch inertia, stops on entering the final selection range, then waits beyond 250ms after snapping to restore originals", async () => {
  vi.useFakeTimers();
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(100);
    run.pointer("pointermove", -50);
    run.advance(350);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    expect(run.session.getSnapshot().position).toBe(22);
    run.advance(100);
    expect(run.session.getSnapshot().position).toBe(22);
    run.advance(500);
    expect(run.session.getSnapshot().position).toBe(23);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    expect(run.rendered().find((item) => item.position === 23)?.width).toBe(42);
    run.advance(350);
    expect(run.rendered().find((item) => item.position === 23)?.y).toBe(-8);
    expect(
      run.rendered().find((item) => item.position === 23)?.width,
    ).toBeCloseTo(99.5555555556);
    await vi.advanceTimersByTimeAsync(250);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(false);
  } finally {
    run.session.close("unmount");
    vi.useRealTimers();
  }
  expect(run.frames.size).toBe(0);
});

it("crosses unloaded positions and virtual windows, fills late data without changing touch opacity, and stops at real endpoints", async () => {
  const pending = new Map<
    number,
    (page: Awaited<ReturnType<ImageDataBoundary["page"]>>) => void
  >();
  const run = open(false, {
    mediaFields: true,
    page: (variables) =>
      new Promise((resolve) => {
        pending.set(variables.filter.page, resolve);
      }),
    image: async () => null,
  });
  try {
    run.pointer("pointerdown", 0);
    run.advance(100);
    run.pointer("pointermove", -2000);
    expect(run.session.getSnapshot()).toMatchObject({
      position: 60,
      image: null,
      notice: null,
    });
    run.advance(350);
    expect(run.rendered().find((item) => item.position === 60)).toMatchObject({
      imageId: null,
      width: 42,
      y: 0,
    });
    const normalOpacity = run.rendered()[0]?.opacity;
    expect(run.rendered().every((item) => item.opacity === normalOpacity)).toBe(
      true,
    );
    pending.get(2)?.({
      totalCount: 100,
      images: Array.from({ length: 50 }, (_, index) => ({
        id: String(index + 51),
        title: `Image ${index + 51}`,
        paths: {},
        visual_files: [{ width: 1600, height: 900 }],
      })),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(run.session.getSnapshot()).toMatchObject({
      position: 60,
      image: { id: "60", title: "Image 60" },
    });
    expect(run.rendered().find((item) => item.position === 60)).toMatchObject({
      imageId: "60",
      width: 42,
      y: 0,
    });
    expect(run.rendered().every((item) => item.opacity === normalOpacity)).toBe(
      true,
    );
    run.pointer("pointermove", -10000);
    expect(run.session.getSnapshot().position).toBe(100);
    run.pointer("pointermove", -9950);
    expect(run.session.getSnapshot().position).toBe(99);
    run.pointer("pointermove", 10000);
    expect(run.session.getSnapshot().position).toBe(1);
    run.pointer("pointermove", 9950);
    expect(run.session.getSnapshot().position).toBe(2);
    run.advance(350);
    expect(run.rendered().length).toBeLessThanOrEqual(28);
  } finally {
    run.session.close("unmount");
  }
});

it("keeps the recognized touch owner when another finger arrives and lets a new manual command stop released inertia", () => {
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -50);
    expect(run.pointer("pointerdown", 100, 2)).toBe("ignored");
    expect(
      run.session.handleFilmstripInput({ type: "pointercancel", pointerId: 2 }),
    ).toBe("ignored");
    expect(run.session.dispatch({ type: "next", source: "keyboard" })).toBe(
      "ignored",
    );
    run.advance(50);
    run.pointer("pointermove", -100);
    expect(run.session.getSnapshot().position).toBe(22);
    run.pointer("pointerup", -100);
    expect(run.session.dispatch({ type: "previous", source: "keyboard" })).toBe(
      "accepted",
    );
    expect(run.session.getSnapshot().position).toBe(21);
    run.advance(1000);
    run.advance(1000);
    expect(run.session.getSnapshot().position).toBe(21);
    run.pointer("pointerdown", 0, 3);
    run.advance(30);
    run.pointer("pointermove", 50, 3);
    expect(run.session.getSnapshot().position).toBe(20);
    run.session.handleFilmstripInput({ type: "pointercancel", pointerId: 3 });
    run.pointer("pointermove", 500, 3);
    run.pointer("pointerup", 500, 3);
    run.advance(1000);
    expect(run.session.getSnapshot().position).toBe(20);
  } finally {
    run.session.close("unmount");
  }
  expect(run.frames.size).toBe(0);
});

it("freezes fingerless inertia on a new touch and prevents the old snap timer from restoring originals during another drag", async () => {
  vi.useFakeTimers();
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    run.advance(80);
    const position = run.session.getSnapshot().position;
    run.pointer("pointerdown", 0, 2);
    run.advance(500);
    expect(run.session.getSnapshot().position).toBe(position);
    run.pointer("pointermove", 50, 2);
    expect(run.session.getSnapshot().position).toBe(position - 1);
    run.advance(200);
    run.pointer("pointerup", 50, 2);
    run.advance(350);
    await vi.advanceTimersByTimeAsync(200);
    run.pointer("pointerdown", 0, 3);
    run.pointer("pointermove", -50, 3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
  } finally {
    run.session.close("unmount");
    vi.useRealTimers();
  }
});

it("uses the browser inertia clock for native takeover and discards its cancelled completion", () => {
  const run = open();
  let time = 0;
  let started = false;
  let cancelled = false;
  let completion: (() => void) | undefined;
  run.session.attachFilmstripDisplay({
    render() {},
    animate(_transition, finish) {
      started = true;
      completion = finish;
      return {
        currentTime: () => time,
        cancel: () => {
          cancelled = true;
        },
      };
    },
  });
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    expect(started).toBe(true);
    time = 100;
    run.advance(16);
    expect(run.session.getSnapshot().position).toBe(25);
    time = 150;
    run.pointer("pointerdown", 0, 2);
    expect(run.session.getSnapshot().position).toBe(27);
    expect(cancelled).toBe(true);
    completion?.();
    run.advance(500);
    expect(run.session.getSnapshot().position).toBe(27);
  } finally {
    run.session.close("unmount");
  }
});

it("keeps originals paused when a fresh touch waits through an older snap completion", async () => {
  vi.useFakeTimers();
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(100);
    run.pointer("pointermove", -50);
    run.advance(200);
    run.pointer("pointerup", -50);
    run.advance(100);
    run.pointer("pointerdown", 0, 2);
    run.advance(250);
    await vi.advanceTimersByTimeAsync(500);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    run.pointer("pointerup", 0, 2);
    await vi.advanceTimersByTimeAsync(250);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(false);
  } finally {
    run.session.close("unmount");
    vi.useRealTimers();
  }
});

it("stops touch inertia before accepting a filmstrip wheel operation", () => {
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    run.session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 1,
      deltaMode: 1,
    });
    expect(run.session.getSnapshot().position).toBe(23);
    run.advance(1000);
    run.advance(1000);
    expect(run.session.getSnapshot().position).toBe(23);
  } finally {
    run.session.close("unmount");
  }
});

it("takes the currently displayed native shrink shape when a control surface consumes the new touch", () => {
  const run = open();
  let sample: ((position: number, offset: number) => FilmstripItem) | undefined;
  let duration = 0;
  let time = 0;
  let displayed: readonly FilmstripItem[] = [];
  const animateProgress: NonNullable<FilmstripDisplayTarget["animate"]> = (
    trajectory,
  ) => {
    if (trajectory.easing !== "linear")
      throw new Error("Only inertia uses the native test clock");
    duration = trajectory.duration;
    sample = (position, offset) =>
      filmstripItem(trajectory.layout, sampleFilmstrip(trajectory, offset), {
        position,
        imageId: String(position),
        title: null,
        fullWidth: (56 * 16) / 9,
      });
    return { currentTime: () => time, cancel() {} };
  };
  run.session.attachFilmstripDisplay({
    render(items) {
      displayed = filmstripItems(items);
    },
    animate: animateProgress,
  });
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    time = 150;
    const expected = sample?.(20, time / duration);
    if (!expected) throw new Error("Native animation did not start");
    const normalOpacity = run
      .rendered()
      .find((item) => item.position === 19)?.opacity;
    for (const offset of [0, 0.2, 0.8, 0.99, 1]) {
      for (const position of [20, 22, 27, 40])
        expect(sample?.(position, offset).opacity).toBe(normalOpacity);
    }
    run.session.handleInput({ type: "consume" });
    run.pointer("pointerdown", 0, 2);
    expect(run.session.getSnapshot().position).toBe(27);
    const item = displayed.find((item) => item.position === 20);
    expect(item?.width).toBeCloseTo(expected.width);
    expect(item?.x).toBeCloseTo(expected.x);
  } finally {
    run.session.close("unmount");
  }
});

it("continues shrinking from the visible native shape after a fresh touch freezes inertia", () => {
  const run = open();
  let time = 0;
  let displayed: readonly FilmstripItem[] = [];
  run.session.attachFilmstripDisplay({
    render(items) {
      displayed = filmstripItems(items);
    },
    animate() {
      return { currentTime: () => time, cancel() {} };
    },
  });
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.pointer("pointerup", -100);
    time = 150;
    run.pointer("pointerdown", 0, 2);
    const width = displayed.find((item) => item.position === 20)?.width;
    expect(width).toBeGreaterThan(42);
    run.pointer("pointermove", -10, 2);
    run.advance(16);
    expect(
      displayed.find((item) => item.position === 20)?.width,
    ).toBeLessThanOrEqual(width ?? 0);
  } finally {
    run.session.close("unmount");
  }
});

it("keeps reduced-motion dragging immediate, snaps without inertia, and releases pending work on close", async () => {
  vi.useFakeTimers();
  const run = open(true);
  try {
    run.pointer("pointerdown", 0);
    run.advance(10);
    run.pointer("pointermove", -400);
    run.advance(16);
    expect(run.session.getSnapshot().position).toBe(28);
    expect(
      run.rendered().every((item) => item.width === 42 && item.y === 0),
    ).toBe(true);
    const normalOpacity = run.rendered()[0]?.opacity;
    expect(run.rendered().every((item) => item.opacity === normalOpacity)).toBe(
      true,
    );
    run.pointer("pointerup", -400);
    expect(run.rendered().find((item) => item.position === 28)).toMatchObject({
      x: 350.22222222222223,
      y: -8,
      opacity: 1,
    });
    run.advance(1000);
    expect(run.session.getSnapshot().position).toBe(28);
    await vi.advanceTimersByTimeAsync(250);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.session.getSnapshot().media.originalsPaused).toBe(false);
    run.pointer("pointerdown", 0, 2);
    run.pointer("pointermove", -400, 2);
    run.session.close("unmount");
    expect(run.frames.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(run.session.getSnapshot().filmstrip.items).toHaveLength(0);
    expect(run.session.getSnapshot().media.resources).toMatchObject({
      thumbnailBytes: 0,
      originalBytes: 0,
      thumbnailDecodedBytes: 0,
      originalDecodedBytes: 0,
    });
  } finally {
    run.session.close("unmount");
    vi.useRealTimers();
  }
});

it("settles an interrupted drag without starting another animation or accepting stale finger events", () => {
  const run = open();
  try {
    run.pointer("pointerdown", 0);
    run.advance(50);
    run.pointer("pointermove", -100);
    run.advance(16);
    const normalOpacity = run.rendered()[0]?.opacity;
    expect(run.rendered().every((item) => item.opacity === normalOpacity)).toBe(
      true,
    );
    run.interrupt();
    expect(run.session.getSnapshot().position).toBe(22);
    expect(run.frames.size).toBe(0);
    expect(run.rendered().find((item) => item.position === 22)?.y).toBe(-8);
    expect(run.rendered().find((item) => item.position === 22)?.opacity).toBe(
      1,
    );
    expect(run.pointer("pointermove", -1000)).toBe("ignored");
    expect(run.pointer("pointerup", -1000)).toBe("ignored");
    run.advance(1000);
    expect(run.session.getSnapshot().position).toBe(22);
  } finally {
    run.session.close("unmount");
  }
});
