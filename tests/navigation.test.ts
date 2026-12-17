import { expect, it, vi } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const image = (id: number | string) => ({
  id: String(id),
  paths: { thumbnail: null },
});
const entry: EntrySnapshot = {
  listId: "navigation",
  generation: 1,
  kind: "images",
  variables: {
    filter: {
      page: 2,
      per_page: 25,
      sort: "random_123",
      q: "portrait",
      direction: "DESC",
    },
    image_filter: { organized: true },
  },
  totalCount: 10000,
  images: Array.from({ length: 25 }, (_, index) => image(index + 26)),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it("corrects the selected image after navigation during a pending position check", async () => {
  const result = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page: () => result.promise, image: async () => null },
  });
  const { session } = controller.open({ ...entry, verifyPosition: true }, "27");
  expect(session?.getSnapshot().image?.id).toBe("27");
  expect(session?.dispatch({ type: "next", source: "button" })).toBe(
    "accepted",
  );
  result.resolve({
    totalCount: 10000,
    images: Array.from({ length: 25 }, (_, i) => image(i + 25)),
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 29,
      image: { id: "28" },
      positionCheck: null,
      notice: null,
    }),
  );
  session?.close("button");
});

it("keeps a relative step across the seed boundary when the opening position shifts", async () => {
  const checked = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const page = vi
    .fn(async ({ filter }: EntrySnapshot["variables"]) => ({
      totalCount: 10000,
      images: Array.from({ length: filter.per_page }, (_, i) =>
        image((filter.page - 1) * filter.per_page + i),
      ),
    }))
    .mockReturnValueOnce(checked.promise);
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  const { session } = controller.open({ ...entry, verifyPosition: true }, "50");
  expect(session?.dispatch({ type: "next", source: "button" })).toBe(
    "accepted",
  );
  checked.resolve({
    totalCount: 10000,
    images: Array.from({ length: 25 }, (_, i) => image(25 + i)),
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 52,
      image: { id: "51" },
      positionCheck: null,
    }),
  );
  session?.close("button");
});

it("cancels a pending position check on close and ignores its late result", async () => {
  const result = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const page = vi.fn().mockReturnValue(result.promise);
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  const { session } = controller.open({ ...entry, verifyPosition: true }, "27");
  session?.close("button");
  expect(page.mock.calls[0]?.[1].aborted).toBe(true);
  result.resolve({ totalCount: 0, images: [] });
  await result.promise;
  expect(page).toHaveBeenCalledTimes(1);
  expect(controller.getSession()).toBeNull();
});

it("reuses the host's partial page, then jumps straight to browsing position 8001", async () => {
  const page = vi.fn(async () => ({
    totalCount: 10000,
    images: Array.from({ length: 50 }, (_, index) => image(index + 8001)),
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  controller.open(entry, "27");
  const session = controller.getSession();
  expect(session?.dispatch({ type: "next", source: "button" })).toBe(
    "accepted",
  );
  expect(session?.getSnapshot()).toMatchObject({
    position: 28,
    image: { id: "28" },
  });
  expect(page).not.toHaveBeenCalled();
  expect(
    session?.dispatch({ type: "jump", position: 8001, source: "position" }),
  ).toBe("accepted");
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 8001,
      image: { id: "8001" },
    }),
  );
  expect(page).toHaveBeenCalledExactlyOnceWith(
    {
      ...entry.variables,
      filter: { ...entry.variables.filter, page: 161, per_page: 50 },
    },
    expect.any(AbortSignal),
  );
  session?.close("button");
});

it("accepts totals in request order and discards cancelled requests even when their transport returns", async () => {
  const first = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const second = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const third = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const page = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  controller.open(entry, "27");
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 25, source: "position" });
  session?.dispatch({ type: "jump", position: 51, source: "position" });
  second.resolve({
    totalCount: 1000,
    images: Array.from({ length: 50 }, (_, index) => image(index + 51)),
  });
  await vi.waitFor(() => expect(session?.getSnapshot().totalCount).toBe(1000));
  first.resolve({
    totalCount: 100,
    images: Array.from({ length: 50 }, (_, index) => image(index + 1)),
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(session?.getSnapshot().totalCount).toBe(1000);
  session?.dispatch({ type: "jump", position: 151, source: "position" });
  const signal = page.mock.calls[2]?.[1] as AbortSignal;
  session?.dispatch({ type: "jump", position: 27, source: "position" });
  expect(signal.aborted).toBe(true);
  third.resolve({ totalCount: 0, images: [] });
  await Promise.resolve();
  await Promise.resolve();
  expect(session?.getSnapshot()).toMatchObject({
    position: 27,
    image: { id: "27" },
    totalCount: 1000,
  });
  session?.close("button");
});

it("bounds all retained image data and reloads evicted positions with the original context", async () => {
  const page = vi.fn(async (variables: EntrySnapshot["variables"]) => ({
    totalCount: 2000,
    images: Array.from({ length: 50 }, (_, index) =>
      image((variables.filter.page - 1) * 50 + index + 1),
    ),
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  controller.open(
    {
      ...entry,
      totalCount: 2000,
      variables: {
        ...entry.variables,
        filter: { ...entry.variables.filter, page: 1, per_page: 1500 },
      },
      images: Array.from({ length: 1500 }, (_, index) => image(index + 1)),
    },
    "500",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 1001, source: "position" });
  await vi.waitFor(() => expect(session?.getSnapshot().image?.id).toBe("1001"));
  const snapshot = session?.getSnapshot();
  expect(snapshot?.resources.cachedRecords).toBe(1000);
  expect(snapshot?.entry.images.some((value) => value.id === "1")).toBe(false);
  expect(snapshot?.entry.images.some((value) => value.id === "990")).toBe(true);
  session?.dispatch({ type: "jump", position: 1, source: "position" });
  await vi.waitFor(() => expect(session?.getSnapshot().image?.id).toBe("1"));
  expect(page).toHaveBeenLastCalledWith(
    {
      ...entry.variables,
      filter: { ...entry.variables.filter, page: 1, per_page: 50 },
    },
    expect.any(AbortSignal),
  );
  session?.close("button");
  expect(session?.getSnapshot().resources.cachedRecords).toBe(0);
  expect(session?.getSnapshot().entry.images).toEqual([]);
});

it("fills only missing positions and fetches missing thumbnail fields by the cached image ID", async () => {
  const page = vi.fn(async () => ({
    totalCount: 10000,
    images: Array.from({ length: 50 }, (_, index) =>
      image(index === 29 ? "replacement" : index + 1),
    ),
  }));
  const findImage = vi.fn(async (id: string) => ({
    ...image(id),
    title: "Original record",
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: findImage },
  });
  controller.open(
    {
      ...entry,
      images: entry.images.map((value) =>
        value.id === "30" ? { ...value, paths: {} } : value,
      ),
    },
    "27",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 1, source: "position" });
  await vi.waitFor(() => expect(session?.getSnapshot().image?.id).toBe("1"));
  session?.dispatch({ type: "jump", position: 30, source: "position" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image).toMatchObject({
      id: "30",
      title: "Original record",
      paths: { thumbnail: null },
    }),
  );
  expect(findImage).toHaveBeenCalledExactlyOnceWith(
    "30",
    expect.any(AbortSignal),
  );
  expect(page).toHaveBeenCalledTimes(1);
  session?.close("button");
});

it("shares two data request slots, prioritizes the current image and releases all work on close", async () => {
  const first = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const second = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const fields = deferred<ReturnType<typeof image> | null>();
  const page = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const findImage = vi.fn(
    (_id: string, _signal: AbortSignal) => fields.promise,
  );
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: findImage },
  });
  controller.open(
    {
      ...entry,
      images: entry.images.map((value) =>
        value.id === "40" ? { ...value, paths: {} } : value,
      ),
    },
    "27",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 25, source: "position" });
  session?.dispatch({ type: "jump", position: 51, source: "position" });
  session?.dispatch({ type: "jump", position: 40, source: "position" });
  expect(findImage).not.toHaveBeenCalled();
  expect(session?.getSnapshot().resources).toMatchObject({
    dataRequests: 2,
    queuedDataRequests: 1,
  });
  first.resolve({
    totalCount: 10000,
    images: Array.from({ length: 25 }, (_, index) => image(index + 1)),
  });
  await vi.waitFor(() => expect(findImage).toHaveBeenCalledTimes(1));
  expect(session?.getSnapshot().resources.dataRequests).toBe(2);
  session?.close("button");
  expect(session?.getSnapshot().resources).toMatchObject({
    dataRequests: 0,
    queuedDataRequests: 0,
    cachedRecords: 0,
  });
  expect((page.mock.calls[1]?.[1] as AbortSignal).aborted).toBe(true);
  expect(findImage.mock.calls[0]?.[1]?.aborted).toBe(true);
  second.resolve({ totalCount: 0, images: [] });
  fields.resolve(image("40"));
  await Promise.resolve();
  await Promise.resolve();
  expect(controller.getSession()).toBeNull();
});

it("times out data locally without retrying and distinguishes a confirmed deleted record", async () => {
  vi.useFakeTimers();
  try {
    const pending = deferred<{
      totalCount: number;
      images: ReturnType<typeof image>[];
    }>();
    const page = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({
        totalCount: 10000,
        images: Array.from({ length: 50 }, (_, index) => image(index + 51)),
      });
    const findImage = vi.fn(async () => null);
    const controller = createViewerController({
      acquire: () => () => {},
      data: { page, image: findImage },
    });
    controller.open(
      {
        ...entry,
        images: entry.images.map((value) =>
          value.id === "30" ? { ...value, paths: {} } : value,
        ),
      },
      "27",
    );
    const session = controller.getSession();
    session?.dispatch({ type: "jump", position: 51, source: "position" });
    await vi.advanceTimersByTimeAsync(30000);
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "failed",
      position: 51,
    });
    expect((page.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(page).toHaveBeenCalledTimes(1);
    session?.dispatch({ type: "retry-data", source: "button" });
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "loading",
      dataRetrying: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "ready",
      image: { id: "51" },
    });
    session?.dispatch({ type: "jump", position: 30, source: "position" });
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "unavailable",
      image: { id: "30" },
    });
    expect(session?.dispatch({ type: "retry-data", source: "button" })).toBe(
      "ignored",
    );
    session?.dispatch({ type: "next", source: "keyboard" });
    expect(session?.getSnapshot()).toMatchObject({
      image: { id: "31" },
      dataStatus: "ready",
    });
    session?.close("button");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("clamps a jump after shrink, preserves a now-outside main image, and handles an empty set", async () => {
  const page = vi
    .fn()
    .mockResolvedValueOnce({
      totalCount: 60,
      images: Array.from({ length: 10 }, (_, index) => image(index + 51)),
    })
    .mockResolvedValueOnce({
      totalCount: 30,
      images: Array.from({ length: 30 }, (_, index) => image(index + 1)),
    })
    .mockResolvedValueOnce({ totalCount: 0, images: [] });
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  controller.open(entry, "27");
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 100, source: "position" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 60,
      image: { id: "60" },
      notice: "list-changed",
    }),
  );
  session?.dispatch({ type: "jump", position: 25, source: "position" });
  session?.dispatch({ type: "jump", position: 60, source: "position" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 60,
      image: { id: "60" },
      totalCount: 30,
      positionValid: false,
    }),
  );
  session?.dispatch({ type: "previous", source: "keyboard" });
  expect(session?.getSnapshot()).toMatchObject({
    position: 30,
    positionValid: true,
    image: { id: "30" },
  });
  session?.dispatch({ type: "jump", position: 0, source: "position" });
  expect(session?.getSnapshot()).toMatchObject({
    position: 30,
    notice: "invalid-position",
  });
  session?.close("button");
  controller.open(entry, "27");
  const empty = controller.getSession();
  empty?.dispatch({ type: "jump", position: 51, source: "position" });
  await vi.waitFor(() =>
    expect(empty?.getSnapshot()).toMatchObject({
      dataStatus: "empty",
      image: null,
      totalCount: 0,
      positionValid: false,
    }),
  );
  expect(empty?.dispatch({ type: "next", source: "keyboard" })).toBe("ignored");
  empty?.close("button");
});

it("loops a two-image browsing set, displays a temporary boundary indicator and ignores single-image navigation", async () => {
  vi.useFakeTimers();
  try {
    const controller = createViewerController({ acquire: () => () => {} });
    const small = {
      ...entry,
      variables: { ...entry.variables, filter: { page: 1, per_page: 2 } },
      images: [image("a"), image("b")],
      totalCount: 2,
    };
    controller.open(small, "b");
    const session = controller.getSession();
    session?.dispatch({ type: "next", source: "button" });
    expect(session?.getSnapshot()).toMatchObject({
      image: { id: "a" },
      position: 1,
      notice: "wrap-start",
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(session?.getSnapshot().notice).toBeNull();
    session?.dispatch({ type: "previous", source: "keyboard" });
    expect(session?.getSnapshot()).toMatchObject({
      image: { id: "b" },
      position: 2,
      notice: "wrap-end",
    });
    controller.open({ ...small, images: [image("a")], totalCount: 1 }, "a");
    expect(
      controller.getSession()?.dispatch({ type: "next", source: "keyboard" }),
    ).toBe("ignored");
    controller.getSession()?.close("button");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("completes missing entry fields by ID and reuses the prefetched next thumbnail when navigating", async () => {
  const released: string[] = [];
  const requested: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: async (variables) => ({
        totalCount: entry.totalCount ?? 0,
        images: Array.from({ length: 50 }, (_, index) =>
          image((variables.filter.page - 1) * 50 + index + 1),
        ),
      }),
      image: async (id) => ({ id, paths: { thumbnail: `/${id}.jpg` } }),
    },
    thumbnail: {
      request: async (url) => {
        requested.push(url);
        return new Response(new Uint8Array([1]), {
          headers: { "content-type": `image/${encodeURIComponent(url)}` },
        });
      },
      decode: async (blob) => {
        const url = decodeURIComponent(blob.type.slice(6));
        return {
          url,
          width: 1,
          height: 1,
          release: () => {
            released.push(url);
          },
        };
      },
    },
  });
  controller.open(
    {
      ...entry,
      images: [
        { id: "27", paths: {} },
        { id: "28", paths: { thumbnail: "/28.jpg" } },
      ],
    },
    "27",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.url).toBe("/27.jpg"),
  );
  session?.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.url).toBe("/28.jpg"),
  );
  expect(released).toEqual([]);
  session?.close("button");
  expect(released.sort()).toEqual(["/27.jpg", "/28.jpg"]);
});

it("budgets failed positions together with image data and permits rereading an evicted failure", async () => {
  const page = vi.fn(async () => {
    throw new Error("Network unavailable");
  });
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page, image: async () => null },
  });
  controller.open({ ...entry, totalCount: 60000 }, "27");
  const session = controller.getSession();
  for (let position = 51; position <= 50051; position += 50) {
    session?.dispatch({ type: "jump", position, source: "position" });
    await Promise.resolve();
    await Promise.resolve();
    expect(session?.getSnapshot().dataStatus).toBe("failed");
  }
  expect(session?.getSnapshot().resources.cachedRecords).toBe(1000);
  const before = page.mock.calls.length;
  session?.dispatch({ type: "jump", position: 51, source: "position" });
  await Promise.resolve();
  await Promise.resolve();
  expect(page).toHaveBeenCalledTimes(before + 1);
  session?.close("button");
});

it("can leave an out-of-range retained main image when the new browsing set has only one image", async () => {
  const response = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const controller = createViewerController({
    acquire: () => () => {},
    data: { page: () => response.promise, image: async () => null },
  });
  controller.open(entry, "27");
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 25, source: "position" });
  session?.dispatch({ type: "jump", position: 27, source: "position" });
  response.resolve({ totalCount: 1, images: [image("1")] });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 27,
      totalCount: 1,
      positionValid: false,
      image: { id: "27" },
    }),
  );
  expect(session?.dispatch({ type: "next", source: "keyboard" })).toBe(
    "accepted",
  );
  expect(session?.getSnapshot()).toMatchObject({
    position: 1,
    image: { id: "1" },
    positionValid: true,
  });
  expect(session?.dispatch({ type: "next", source: "keyboard" })).toBe(
    "ignored",
  );
  session?.close("button");
});

it("cancels collection work at closing while retaining the exit image and opening only the final pending entry", async () => {
  const pageResult = deferred<{
    totalCount: number;
    images: ReturnType<typeof image>[];
  }>();
  const exitResult = deferred<void>();
  let requestSignal: AbortSignal | undefined;
  const controller = createViewerController(
    {
      acquire: () => () => {},
      data: {
        page: (_variables, signal) => {
          requestSignal = signal;
          return pageResult.promise;
        },
        image: async () => null,
      },
    },
    { exit: () => exitResult.promise },
  );
  controller.open(entry, "27");
  const old = controller.getSession();
  old?.dispatch({ type: "jump", position: 25, source: "position" });
  old?.dispatch({ type: "jump", position: 27, source: "position" });
  old?.close("button");
  expect(requestSignal?.aborted).toBe(true);
  expect(old?.getSnapshot()).toMatchObject({
    status: "closing",
    image: { id: "27" },
    resources: { dataRequests: 0, queuedDataRequests: 0 },
  });
  controller.open(entry, "28");
  controller.open(entry, "29");
  pageResult.resolve({ totalCount: 0, images: [] });
  await Promise.resolve();
  await Promise.resolve();
  expect(old?.getSnapshot()).toMatchObject({
    status: "closing",
    totalCount: 10000,
    image: { id: "27" },
  });
  exitResult.resolve();
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      status: "open",
      image: { id: "29" },
    }),
  );
  expect(old?.getSnapshot().resources.cachedRecords).toBe(0);
  expect(old?.dispatch({ type: "next", source: "keyboard" })).toBe("ignored");
  controller.getSession()?.close("unmount");
});
