import { expect, it, vi } from "vitest";
import {
  filmstripItems,
  sampleFilmstrip,
} from "../src/viewer/filmstrip/layout";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "filmstrip",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 100 }, image_filter: {} },
  totalCount: 100,
  images: Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 1),
    paths: { thumbnail: `/thumbnail/${index + 1}` },
    visual_files: [{ width: index === 49 ? 1600 : 600, height: 900 }],
  })),
};

it("retires older interrupted shapes while the entering and exiting thumbnails keep moving", () => {
  let now = 0;
  let nextFrame = 0;
  const frames = new Map<number, () => void>();
  let painted: readonly import("../src/viewer/filmstrip/controller").FilmstripItem[] =
    [];
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1370, height: 693 }),
    motion: {
      now: () => now,
      requestFrame(callback) {
        frames.set(++nextFrame, callback);
        return nextFrame;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
      reducedMotion: () => false,
    },
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 1370,
    height: 693,
    source: "layout",
  });
  session.attachFilmstripDisplay({
    render: (items) => {
      painted = filmstripItems(items);
    },
  });
  try {
    for (const direction of [1, 1, 1, 1, 1, -1, -1]) {
      session.handleFilmstripInput({
        type: "wheel",
        deltaX: 0,
        deltaY: direction * 80,
        deltaMode: 0,
      });
      expect(
        painted.filter((item) => item.y < -0.00001).length,
      ).toBeLessThanOrEqual(2);
      const before = new Map(painted.map((item) => [item.position, item.x]));
      now += 40;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback();
      expect(
        painted.every(
          (item) =>
            !before.has(item.position) ||
            Math.abs(item.x - (before.get(item.position) ?? item.x)) > 0.00001,
        ),
      ).toBe(true);
    }
    now += 350;
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
    expect(painted.filter((item) => item.y < -0.00001)).toHaveLength(1);
  } finally {
    session.close("unmount");
  }
});

it("centers the selected filmstrip item on the measured main canvas with exact responsive dimensions", () => {
  let width = 1024;
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width, height: 800 }),
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 694,
    height: 800,
    source: "layout",
  });
  expect(session.getSnapshot().filmstrip).toMatchObject({
    visible: true,
    height: 56,
    gap: 8,
    lift: 8,
    bottom: 15,
    center: 347,
  });
  expect(
    session.getSnapshot().filmstrip.items.find((item) => item.position === 50),
  ).toMatchObject({ x: 297.22222222222223, y: -8 });
  session.dispatch({ type: "toggle-information", source: "button" });
  width = 1023;
  session.dispatch({
    type: "measure-canvas",
    width: 1023,
    height: 800,
    source: "layout",
  });
  expect(session.getSnapshot().filmstrip).toMatchObject({
    visible: false,
    items: [],
  });
  session.dispatch({ type: "toggle-information", source: "button" });
  expect(session.getSnapshot().filmstrip).toMatchObject({
    visible: true,
    height: 46,
    gap: 6,
    lift: 6,
    bottom: 12,
    center: 511.5,
  });
  expect(
    session.getSnapshot().filmstrip.items.find((item) => item.position === 49)
      ?.width,
  ).toBe(34.5);
  session.close("unmount");
});

it("selects another filmstrip position immediately and leaves the current item's image pose untouched", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "50",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  expect(
    session.dispatch({
      type: "select-filmstrip",
      position: 51,
      source: "filmstrip",
    }),
  ).toBe("accepted");
  expect(session.getSnapshot().position).toBe(51);
  const before = session.getSnapshot();
  expect(
    session.dispatch({
      type: "select-filmstrip",
      position: 51,
      source: "filmstrip",
    }),
  ).toBe("ignored");
  expect(session.getSnapshot()).toBe(before);
  expect(
    session.dispatch({
      type: "select-filmstrip",
      position: 0,
      source: "filmstrip",
    }),
  ).toBe("invalid");
  session.close("unmount");
});

it("continues a 350ms filmstrip selection from the last painted shape without broadcasting animation frames", () => {
  let now = 0;
  let next = 0;
  const frames = new Map<number, () => void>();
  const motion = {
    now: () => now,
    requestFrame: (callback: () => void) => {
      frames.set(++next, callback);
      return next;
    },
    cancelFrame: (id: number) => {
      frames.delete(id);
    },
    reducedMotion: () => false,
  };
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1024, height: 800 }),
    motion,
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 694,
    height: 800,
    source: "layout",
  });
  let painted: readonly { position: number; width: number; y: number }[] = [];
  session.attachFilmstripDisplay({
    render: (items) => {
      painted = filmstripItems(items);
    },
  });
  session.dispatch({
    type: "select-filmstrip",
    position: 51,
    source: "filmstrip",
  });
  let broadcasts = 0;
  session.subscribe(() => {
    broadcasts++;
  });
  now = 175;
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback();
  expect(painted.find((item) => item.position === 50)?.y).toBeCloseTo(
    -1.640527888,
    5,
  );
  expect(broadcasts).toBe(0);
  const outgoing = painted.find((item) => item.position === 51);
  session.dispatch({
    type: "select-filmstrip",
    position: 49,
    source: "filmstrip",
  });
  expect(painted.find((item) => item.position === 50)?.y).toBe(0);
  expect(painted.find((item) => item.position === 51)?.y).toBe(outgoing?.y);
  now = 525;
  const final = [...frames.values()];
  frames.clear();
  for (const callback of final) callback();
  expect(painted.find((item) => item.position === 49)?.y).toBe(-8);
  expect(frames.size).toBe(0);
  session.close("unmount");
});

it("requests all visible filmstrip media independently of the 51-position active preload window", () => {
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 4000, height: 800 }),
    thumbnail: {
      request: () => new Promise(() => {}),
      decode: async () => ({
        url: "data:image/test",
        width: 10,
        height: 10,
        release() {},
      }),
    },
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 4000,
    height: 800,
    source: "layout",
  });
  const visible = session
    .getSnapshot()
    .filmstrip.items.filter((item) => item.x < 4000 && item.x + item.width > 0);
  expect(visible.length).toBeGreaterThan(51);
  expect(
    visible.every((item) =>
      session
        .getSnapshot()
        .media.thumbnails.some((media) => media.imageId === item.imageId),
    ),
  ).toBe(true);
  session.close("unmount");
});

it("keeps single images hidden and centers either end of a two-image collection without duplication", () => {
  for (const count of [1, 2]) {
    const session = createViewerController({ acquire: () => () => {} }).open(
      { ...entry, totalCount: count, images: entry.images.slice(0, count) },
      "1",
    ).session;
    if (!session) throw new Error("Session did not open");
    session.dispatch({
      type: "measure-canvas",
      width: 390,
      height: 844,
      source: "layout",
    });
    expect(session.getSnapshot().filmstrip.visible).toBe(count > 1);
    expect(
      session.getSnapshot().filmstrip.items.map((item) => item.position),
    ).toEqual(count === 1 ? [] : [1, 2]);
    if (count === 2) {
      expect(session.getSnapshot().filmstrip.items[0]?.x).toBe(177.75);
      session.dispatch({
        type: "select-filmstrip",
        position: 2,
        source: "filmstrip",
      });
      expect(session.getSnapshot().filmstrip.items[1]?.x).toBe(177.75);
      expect(session.getSnapshot().filmstrip.items[0]?.x).toBe(137.25);
    }
    session.close("unmount");
  }
});

it("lets unknown filmstrip positions be selected and accepts late dimensions without taking back selection", async () => {
  const pending = new Map<
    string,
    (image: import("../src/viewer/session").ViewerImage | null) => void
  >();
  const session = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: async () => ({ totalCount: 2, images: [] }),
      image: (id) =>
        new Promise((resolve) => {
          pending.set(id, resolve);
        }),
    },
  }).open(
    {
      ...entry,
      totalCount: 2,
      images: [
        { id: "1", paths: { thumbnail: "/thumb/1" } },
        { id: "2", paths: { thumbnail: "/thumb/2" } },
      ],
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  session.dispatch({
    type: "select-filmstrip",
    position: 2,
    source: "filmstrip",
  });
  pending.get("1")?.({
    id: "1",
    paths: { thumbnail: "/thumb/1", image: "/image/1" },
    visual_files: [{ width: 1600, height: 900 }],
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(session.getSnapshot().position).toBe(2);
  expect(
    session.getSnapshot().filmstrip.items.map((item) => item.width),
  ).toEqual([34.5, 34.5]);
  pending.get("2")?.({
    id: "2",
    paths: { thumbnail: "/thumb/2", image: "/image/2" },
    visual_files: [{ width: 1600, height: 900 }],
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(session.getSnapshot().image?.id).toBe("2");
  expect(session.getSnapshot().filmstrip.items[1]?.width).toBeCloseTo(
    81.7777777778,
  );
  session.close("unmount");
});

it("samples native filmstrip time on takeover and rejects late completion after close", () => {
  let time = 0;
  let cancelled = 0;
  const transitions: {
    from: readonly import("../src/viewer/filmstrip/controller").FilmstripItem[];
    finish: () => void;
  }[] = [];
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1024, height: 800 }),
    motion: {
      now: () => 0,
      requestFrame: () => {
        throw new Error("Unexpected fallback");
      },
      cancelFrame() {},
      reducedMotion: () => false,
    },
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 694,
    height: 800,
    source: "layout",
  });
  session.attachFilmstripDisplay({
    render() {},
    animate: (transition, finish) => {
      transitions.push({
        from: filmstripItems({
          layout: transition.layout,
          pose: sampleFilmstrip(transition, 0),
        }),
        finish,
      });
      return {
        currentTime: () => time,
        cancel: () => {
          cancelled++;
        },
      };
    },
  });
  session.dispatch({
    type: "select-filmstrip",
    position: 51,
    source: "filmstrip",
  });
  time = 175;
  session.dispatch({
    type: "select-filmstrip",
    position: 49,
    source: "filmstrip",
  });
  expect(
    transitions[1]?.from.find((item) => item.position === 51)?.y,
  ).toBeCloseTo(-6.359472112, 5);
  expect(transitions[1]?.from.find((item) => item.position === 50)?.y).toBe(0);
  transitions[0]?.finish();
  expect(session.getSnapshot().position).toBe(49);
  expect(cancelled).toBe(1);
  session.close("unmount");
  const closed = session.getSnapshot();
  transitions[1]?.finish();
  expect(session.getSnapshot()).toBe(closed);
  expect(cancelled).toBe(2);
  expect(closed.filmstrip.items).toEqual([]);
});

it("stops hidden filmstrip motion, restores the current item, and settles reduced-motion selections", () => {
  vi.useFakeTimers();
  let next = 0;
  let reduced = false;
  const frames = new Map<number, () => void>();
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => Date.now(),
      requestFrame: (callback) => {
        frames.set(++next, callback);
        return next;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
      reducedMotion: () => reduced,
    },
  }).open(entry, "50").session;
  if (!session) throw new Error("Session did not open");
  try {
    session.dispatch({
      type: "measure-canvas",
      width: 390,
      height: 844,
      source: "layout",
    });
    let painted: readonly import("../src/viewer/filmstrip/controller").FilmstripItem[] =
      [];
    session.attachFilmstripDisplay({
      render: (items) => {
        painted = filmstripItems(items);
      },
    });
    session.dispatch({
      type: "select-filmstrip",
      position: 51,
      source: "filmstrip",
    });
    expect(frames.size).toBe(1);
    const old = [...frames.values()];
    const tap = () => {
      session.handleInput({
        type: "pointerdown",
        pointerType: "mouse",
        pointerId: 1,
        x: 0,
        y: 0,
      });
      session.handleInput({
        type: "pointerup",
        pointerType: "mouse",
        pointerId: 1,
        x: 0,
        y: 0,
      });
      vi.advanceTimersByTime(300);
    };
    tap();
    expect(session.getSnapshot().filmstrip.visible).toBe(false);
    expect(frames.size).toBe(0);
    for (const callback of old) callback();
    expect(painted).toEqual([]);
    session.dispatch({ type: "next", source: "keyboard" });
    expect(frames.size).toBe(0);
    tap();
    expect(session.getSnapshot().filmstrip.visible).toBe(true);
    expect(painted.find((item) => item.position === 52)?.y).toBe(-6);
    reduced = true;
    session.dispatch({
      type: "select-filmstrip",
      position: 53,
      source: "filmstrip",
    });
    expect(painted.find((item) => item.position === 53)?.y).toBe(-6);
    expect(frames.size).toBe(0);
  } finally {
    session.close("unmount");
    vi.useRealTimers();
  }
});

it("builds only the target neighborhood on remote jumps and retains exactly five buffer items after settling", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    { ...entry, totalCount: 10000 },
    "50",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  for (const position of [9990, 1, 5000, 10000, 50, 7000]) {
    session.dispatch({ type: "jump", position, source: "position" });
    const items = session.getSnapshot().filmstrip.items;
    const visible = items.filter(
      (item) => item.x < 390 && item.x + item.width > 0,
    );
    const first = visible[0];
    const last = visible.at(-1);
    if (!first || !last) throw new Error("Visible filmstrip items are missing");
    expect(items[0]?.position).toBe(Math.max(1, first.position - 5));
    expect(items.at(-1)?.position).toBe(Math.min(10000, last.position + 5));
    const selected = items.find((item) => item.position === position);
    if (!selected) throw new Error("Selected item is missing");
    expect(selected.x + selected.width / 2).toBe(195);
    expect(items.some((item) => item.position === position - 50)).toBe(false);
    expect(session.getSnapshot().position).toBe(position);
  }
  session.dispatch({
    type: "select-filmstrip",
    position: 7001,
    source: "filmstrip",
  });
  expect(session.getSnapshot().position).toBe(7001);
  expect(session.getSnapshot().image).toBeNull();
  session.close("unmount");
});

it("widens the current thumbnail when the media owner discovers original dimensions without metadata dimensions", async () => {
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:image/test,decoded",
        width: 1600,
        height: 900,
        release() {},
      }),
    },
  }).open(
    {
      ...entry,
      totalCount: 2,
      images: [
        {
          id: "1",
          paths: { thumbnail: "/thumb/1", image: "/original/1" },
          visual_files: [{ __typename: "ImageFile", width: 0, height: 0 }],
        },
        { id: "2", paths: { thumbnail: "/thumb/2" } },
      ],
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  await vi.waitFor(() =>
    expect(session.getSnapshot().media.dimensions).toEqual({
      width: 1600,
      height: 900,
    }),
  );
  expect(session.getSnapshot().filmstrip.items[0]?.width).toBeCloseTo(
    81.7777777778,
  );
  session.close("unmount");
});

it("keeps nearby jumps and wheel boundary wraps immediate while ordinary selection uses native motion", () => {
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1370, height: 693 }),
    motion: {
      now: () => 0,
      requestFrame: () => 1,
      cancelFrame() {},
      reducedMotion: () => false,
    },
  }).open(
    { ...entry, totalCount: 3, images: entry.images.slice(0, 3) },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 1040,
    height: 693,
    source: "layout",
  });
  const animate = vi.fn(() => ({ currentTime: () => 0, cancel() {} }));
  session.attachFilmstripDisplay({ render() {}, animate });
  try {
    session.dispatch({ type: "jump", position: 2, source: "position" });
    expect(animate).not.toHaveBeenCalled();
    session.dispatch({
      type: "select-filmstrip",
      position: 3,
      source: "filmstrip",
    });
    expect(animate).toHaveBeenCalledTimes(1);
    animate.mockClear();
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 80,
      deltaMode: 0,
    });
    expect(session.getSnapshot().position).toBe(1);
    expect(animate).not.toHaveBeenCalled();
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: -80,
      deltaMode: 0,
    });
    expect(session.getSnapshot().position).toBe(3);
    expect(animate).not.toHaveBeenCalled();
    session.dispatch({ type: "next", source: "button" });
    expect(session.getSnapshot().position).toBe(1);
    expect(animate).not.toHaveBeenCalled();
    // A later step in one wheel transaction must retain the wrap's immediate path.
    for (const { deltaY, position } of [
      { deltaY: -160, position: 2 },
      { deltaY: 160, position: 1 },
    ]) {
      session.handleFilmstripInput({
        type: "wheel",
        deltaX: 0,
        deltaY,
        deltaMode: 0,
      });
      expect(session.getSnapshot().position).toBe(position);
      expect(animate).not.toHaveBeenCalled();
    }
  } finally {
    session.close("unmount");
  }
});
