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
  listId: "wheel",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
  totalCount: 10,
  images: Array.from({ length: 10 }, (_, index) => ({
    id: String(index + 1),
    paths: {},
  })),
};

it("preserves final positions and wrap notices when a wheel event spans several complete rounds", () => {
  for (const start of [1, 3, 10]) {
    for (const steps of [-31, -20, -10, -9, -1, 1, 9, 10, 20, 31]) {
      const session = createViewerController({ acquire: () => () => {} }).open(
        entry,
        String(start),
      ).session;
      if (!session) throw new Error("Session did not open");
      session.dispatch({
        type: "measure-canvas",
        width: 800,
        height: 600,
        source: "layout",
      });
      let position = start;
      let notice: "wrap-start" | "wrap-end" | null = null;
      const direction = Math.sign(steps);
      for (let i = 0; i < Math.abs(steps); i++) {
        position += direction;
        notice =
          position > 10 ? "wrap-start" : position < 1 ? "wrap-end" : null;
        if (position > 10) position = 1;
        if (position < 1) position = 10;
      }
      try {
        session.handleFilmstripInput({
          type: "wheel",
          deltaX: 0,
          deltaY: steps * 80,
          deltaMode: 0,
        });
        expect(session.getSnapshot().position).toBe(position);
        expect(session.getSnapshot().notice).toBe(notice);
      } finally {
        session.close("unmount");
      }
    }
  }
});

it("requests only the final image and visible neighbors when one wheel event crosses uncached records", async () => {
  const image = vi.fn(async (id: string) => ({
    id,
    paths: { thumbnail: null },
    title: id,
    code: null,
    date: null,
    photographer: null,
    details: null,
    urls: [],
    rating100: null,
    o_counter: 0,
    visual_files: [],
    performers: [],
    galleries: [],
    studio: null,
    tags: [],
  }));
  const session = createViewerController({
    acquire: () => () => {},
    data: { image, page: async () => ({ totalCount: 100, images: [] }) },
  }).open(
    {
      ...entry,
      totalCount: 100,
      variables: { ...entry.variables, filter: { page: 1, per_page: 100 } },
      images: Array.from({ length: 100 }, (_, i) => ({
        id: String(i + 1),
        paths: {},
      })),
    },
    "40",
  ).session;
  if (!session) throw new Error("Session did not open");
  try {
    session.dispatch({
      type: "measure-canvas",
      width: 100,
      height: 600,
      source: "layout",
    });
    await vi.waitFor(() =>
      expect(session.getSnapshot().resources.dataRequests).toBe(0),
    );
    image.mockClear();
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 640,
      deltaMode: 0,
    });
    expect(session.getSnapshot().position).toBe(48);
    await vi.waitFor(() =>
      expect(session.getSnapshot().resources.dataRequests).toBe(0),
    );
    const requested = image.mock.calls.map((call) => call[0]);
    expect(requested).toContain("48");
    expect(requested).not.toContain("42");
    expect(requested).not.toContain("43");
  } finally {
    session.close("unmount");
  }
});

it("advances one image for a mouse wheel notch and accumulates continuous trackpad CSS pixels", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  expect(
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
    }),
  ).toBe("accepted");
  expect(session.getSnapshot().position).toBe(4);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 0,
    deltaY: 240,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(7);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 39,
    deltaY: 0,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(7);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 41,
    deltaY: 0,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(8);
  session.close("unmount");
});

it("pauses originals from the first partial input through 250ms after the inertia tail and clears its timer on close", async () => {
  vi.useFakeTimers();
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const wheel = (deltaY: number) =>
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY,
      deltaMode: 0,
    });
  try {
    wheel(20);
    expect(session.getSnapshot().position).toBe(3);
    expect(session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(240);
    wheel(10);
    await vi.advanceTimersByTimeAsync(249);
    expect(session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.getSnapshot().media.originalsPaused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.getSnapshot().media.originalsPaused).toBe(false);
    wheel(1);
    session.close("unmount");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getSnapshot().status).toBe("closed");
  } finally {
    session.close("unmount");
    vi.useRealTimers();
  }
});

it("drops old partial wheel input when another control takes ownership and never replays blocked events", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const wheel = (deltaY: number) =>
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY,
      deltaMode: 0,
    });
  wheel(60);
  session.handleInput({
    type: "pointerdown",
    pointerId: 1,
    pointerType: "touch",
    x: 0,
    y: 0,
  });
  expect(wheel(240)).toBe("ignored");
  session.handleInput({ type: "pointercancel", pointerId: 1 });
  wheel(20);
  expect(session.getSnapshot().position).toBe(3);
  wheel(60);
  expect(session.getSnapshot().position).toBe(4);
  wheel(60);
  session.dispatch({ type: "next", source: "keyboard" });
  wheel(20);
  expect(session.getSnapshot().position).toBe(5);
  wheel(-40);
  wheel(-40);
  expect(session.getSnapshot().position).toBe(4);
  session.close("unmount");
});

it("continues each selection without waiting, leaves substep animation alone, and directly wraps a two-image filmstrip", () => {
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => 100,
      requestFrame: () => 1,
      cancelFrame() {},
      reducedMotion: () => false,
    },
  }).open(
    { ...entry, totalCount: 2, images: entry.images.slice(0, 2) },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  let animations = 0;
  let cancellations = 0;
  session.attachFilmstripDisplay({
    render() {},
    animate() {
      animations++;
      return {
        currentTime: () => 100,
        cancel() {
          cancellations++;
        },
      };
    },
  });
  const wheel = (deltaY: number) =>
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY,
      deltaMode: 0,
    });
  wheel(80);
  expect(session.getSnapshot().position).toBe(2);
  expect(animations).toBe(1);
  wheel(20);
  expect(animations).toBe(1);
  expect(cancellations).toBe(0);
  wheel(60);
  expect(session.getSnapshot()).toMatchObject({
    position: 1,
    notice: "wrap-start",
  });
  expect(animations).toBe(1);
  expect(cancellations).toBe(1);
  wheel(-80);
  expect(session.getSnapshot()).toMatchObject({
    position: 2,
    notice: "wrap-end",
  });
  expect(animations).toBe(1);
  session.close("unmount");
});

it("keeps late original decoding hidden while thumbnails fill immediately and resumes only the latest demand", async () => {
  const pending: Array<{ url: string; finish: () => void }> = [];
  const requests: Array<{ url: string; signal: AbortSignal }> = [];
  const released: string[] = [];
  const records = entry.images.map((image) => ({
    ...image,
    paths: { thumbnail: `/thumb/${image.id}`, image: `/original/${image.id}` },
    visual_files: [{ width: 100, height: 100 }],
  }));
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url, signal) => {
        requests.push({ url, signal });
        return new Response(url, {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        });
      },
      decode: async (blob) => {
        const url = blob.type.replace("image", "").replaceAll("-", "/");
        if (url.startsWith("/original/"))
          await new Promise<void>((finish) => pending.push({ url, finish }));
        return {
          url: `data:${url}`,
          width: 100,
          height: 100,
          release: () => released.push(url),
        };
      },
    },
  }).open({ ...entry, images: records }, "3").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  try {
    await vi.waitFor(() => expect(pending[0]?.url).toBe("/original/3"));
    vi.useFakeTimers();
    const wheel = (deltaY: number) =>
      session.handleFilmstripInput({
        type: "wheel",
        deltaX: 0,
        deltaY,
        deltaMode: 0,
      });
    wheel(240);
    expect(session.getSnapshot().position).toBe(6);
    expect(
      requests
        .filter((request) => request.url.startsWith("/original/"))
        .every((request) => request.signal.aborted),
    ).toBe(true);
    pending[0]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().media.originalsPaused).toBe(true);
    expect(session.getSnapshot().media.display).not.toBe("original");
    expect(released).toContain("/original/3");
    wheel(-240);
    expect(session.getSnapshot().position).toBe(3);
    await vi.advanceTimersByTimeAsync(250);
    expect(session.getSnapshot().media.display).toBe("thumbnail");
    expect(pending).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(session.getSnapshot().media.originalsPaused).toBe(false);
    expect(pending[1]?.url).toBe("/original/3");
    pending[1]?.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().media.display).toBe("original");
    expect(
      session.getSnapshot().media.resources.retainedOriginals,
    ).toBeLessThanOrEqual(3);
    expect(
      session.getSnapshot().media.resources.originalDecodedBytes,
    ).toBeLessThanOrEqual(64 * 1024 * 1024);
  } finally {
    session.close("unmount");
    for (const decode of pending) decode.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getSnapshot().media.resources.pendingDecodes).toBe(0);
    vi.useRealTimers();
  }
});

it("retargets wheel selections from the displayed shape without starting a main-image transition", () => {
  const session = createViewerController({
    acquire: () => () => {},
    motion: {
      now: () => 100,
      requestFrame: () => 1,
      cancelFrame() {},
      reducedMotion: () => false,
    },
  }).open(entry, "3").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const starts: Array<
    readonly import("../src/viewer/filmstrip/controller").FilmstripItem[]
  > = [];
  let cancellations = 0;
  session.attachFilmstripDisplay({
    render() {},
    animate(transition) {
      starts.push(
        filmstripItems({
          layout: transition.layout,
          pose: sampleFilmstrip(transition, 0),
        }),
      );
      return {
        currentTime: () => 100,
        cancel() {
          cancellations++;
        },
      };
    },
  });
  const wheel = (deltaY: number) =>
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY,
      deltaMode: 0,
    });
  wheel(80);
  const start = starts[0]?.find((item) => item.position === 3)?.x;
  wheel(240);
  expect(session.getSnapshot()).toMatchObject({
    position: 7,
    image: { id: "7" },
  });
  // One transaction paints the final position of a multi-step wheel event.
  expect(starts).toHaveLength(2);
  expect(cancellations).toBe(1);
  expect(starts[1]?.find((item) => item.position === 3)?.x).toBeLessThan(
    start ?? 0,
  );
  expect(starts[1]?.find((item) => item.position === 3)?.x).toBeGreaterThan(
    300,
  );
  wheel(20);
  expect(cancellations).toBe(1);
  session.close("unmount");
  expect(cancellations).toBe(2);
});

it("ignores zero, invalid and single-image input without pausing originals", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  expect(
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
    }),
  ).toBe("ignored");
  expect(
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: Number.NaN,
      deltaMode: 0,
    }),
  ).toBe("invalid");
  expect(session.getSnapshot().media.originalsPaused).toBe(false);
  session.close("unmount");
  const single = createViewerController({ acquire: () => () => {} }).open(
    { ...entry, totalCount: 1, images: entry.images.slice(0, 1) },
    "1",
  ).session;
  if (!single) throw new Error("Session did not open");
  single.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  expect(
    single.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 240,
      deltaMode: 0,
    }),
  ).toBe("ignored");
  expect(single.getSnapshot().media.originalsPaused).toBe(false);
  single.close("unmount");
});

it("hides the filmstrip while the narrow information drawer owns its surface and discards partial wheel input", () => {
  let width = 1023;
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width, height: 800 }),
  }).open(entry, "3").session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width,
    height: 800,
    source: "layout",
  });
  const wheel = (deltaY: number) =>
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY,
      deltaMode: 0,
    });
  wheel(60);
  session.dispatch({ type: "toggle-information", source: "button" });
  expect(session.getSnapshot().filmstrip.visible).toBe(false);
  expect(wheel(240)).toBe("ignored");
  session.dispatch({ type: "toggle-information", source: "button" });
  expect(session.getSnapshot().filmstrip.visible).toBe(true);
  wheel(20);
  expect(session.getSnapshot().position).toBe(3);
  width = 1024;
  session.dispatch({
    type: "measure-canvas",
    width: 694,
    height: 800,
    source: "layout",
  });
  session.dispatch({ type: "toggle-information", source: "button" });
  expect(session.getSnapshot().filmstrip.visible).toBe(true);
  session.close("unmount");
});
