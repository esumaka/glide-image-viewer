import { afterEach, expect, it, vi } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "root-images",
  generation: 1,
  kind: "images",
  variables: {
    filter: { page: 2, per_page: 60, sort: "rating", direction: "DESC" },
    image_filter: {},
  },
  totalCount: 140,
  images: [{ id: "clicked", rating100: 1, paths: { thumbnail: null } }],
};
const controllers: ReturnType<typeof createViewerController>[] = [];
function viewer(
  options: Partial<Parameters<typeof createViewerController>[0]> = {},
  lifecycle: Parameters<typeof createViewerController>[1] = {},
) {
  const controller = createViewerController(
    { acquire: () => () => {}, ...options },
    lifecycle,
  );
  controllers.push(controller);
  return controller;
}
afterEach(() => {
  for (const controller of controllers.splice(0))
    controller.getSession()?.close("unmount");
});

it("counts the gallery preview against the shared request budget and ignores it after close", async () => {
  let resolvePreview!: (image: {
    id: string;
    paths: { thumbnail: null };
  }) => void;
  let previewSignal: AbortSignal | undefined;
  const controller = viewer({
    data: {
      galleryImage: (_id, _index, signal) => {
        previewSignal = signal;
        return new Promise((resolve) => {
          resolvePreview = resolve;
        });
      },
      image: async () => null,
      page: () => new Promise(() => {}),
    },
  });
  controller.open(
    {
      ...entry,
      source: { scopeId: "galleries", kind: "galleries", galleryId: "15" },
      intent: "gallery-scrubber",
      images: [],
      totalCount: null,
      targetPosition: 51,
    },
    "",
  );
  const session = controller.getSession();
  expect(session?.getSnapshot().resources.dataRequests).toBe(2);
  session?.close("button");
  expect(previewSignal?.aborted).toBe(true);
  resolvePreview({ id: "late-preview", paths: { thumbnail: null } });
  await Promise.resolve();
  expect(session?.getSnapshot()).toMatchObject({
    status: "closed",
    image: null,
    resources: { dataRequests: 0 },
  });
});

it("keeps a captured gallery preview on initial failure but allows only retry and close", async () => {
  const page = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({
      totalCount: 2,
      images: [
        { id: "first", paths: { thumbnail: null } },
        { id: "effective", paths: { thumbnail: null } },
      ],
    });
  const controller = viewer({ data: { image: async () => null, page } });
  controller.open(
    {
      ...entry,
      source: { scopeId: "gallery-list", kind: "galleries", galleryId: "15" },
      intent: "gallery-scrubber",
      targetPosition: 2,
      totalCount: 3,
      variables: {
        ...entry.variables,
        filter: { page: 1, per_page: 50, sort: "path" },
      },
      imageOffset: 1,
      images: [{ id: "captured", paths: { thumbnail: null } }],
    },
    "captured",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "failed",
      initialLoadFailed: true,
      image: { id: "captured" },
    }),
  );
  expect(session?.dispatch({ type: "next", source: "button" })).toBe("ignored");
  expect(session?.dispatch({ type: "retry-data", source: "button" })).toBe(
    "accepted",
  );
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "ready",
      initialLoadFailed: false,
      position: 2,
      image: { id: "effective" },
    }),
  );
});

it("shows the gallery index preview until the effective page replaces it at the same position", async () => {
  let finishPage!: (value: {
    totalCount: number;
    images: { id: string; paths: { thumbnail: null } }[];
  }) => void;
  const controller = viewer({
    data: {
      galleryImage: async () => ({
        id: "preview-498",
        paths: { thumbnail: null },
      }),
      image: async () => null,
      page: () =>
        new Promise((resolve) => {
          finishPage = resolve;
        }),
    },
  });
  controller.open(
    {
      ...entry,
      source: { scopeId: "galleries", kind: "galleries", galleryId: "15" },
      intent: "gallery-scrubber",
      images: [],
      totalCount: null,
      targetPosition: 1051,
      variables: {
        filter: { page: 1, per_page: 50, sort: "path", direction: "ASC" },
        image_filter: { galleries: { value: ["15"], modifier: "INCLUDES" } },
      },
    },
    "",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.id).toBe("preview-498"),
  );
  finishPage({
    totalCount: 1051,
    images: [{ id: "effective-last", paths: { thumbnail: null } }],
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      position: 1051,
      image: { id: "effective-last" },
      dataStatus: "ready",
    }),
  );
  expect(session?.dispatch({ type: "previous", source: "keyboard" })).toBe(
    "accepted",
  );
});

it.each([
  0, 1, 2,
])("accepts a gallery page with %s results and rejects its late preview", async (totalCount) => {
  let finishPreview!: (image: {
    id: string;
    paths: { thumbnail: null };
  }) => void;
  const controller = viewer({
    data: {
      galleryImage: () =>
        new Promise((resolve) => {
          finishPreview = resolve;
        }),
      image: async () => null,
      page: async () => ({
        totalCount,
        images: Array.from({ length: totalCount }, (_, i) => ({
          id: `effective-${i + 1}`,
          paths: { thumbnail: null },
        })),
      }),
    },
  });
  controller.open(
    {
      ...entry,
      source: { scopeId: "galleries", kind: "galleries", galleryId: "15" },
      intent: "gallery-scrubber",
      images: [],
      totalCount: null,
      targetPosition: 2,
      variables: {
        filter: { page: 1, per_page: 50, sort: "path" },
        image_filter: {},
      },
    },
    "",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      totalCount,
      position: totalCount,
      dataStatus: totalCount ? "ready" : "empty",
    }),
  );
  finishPreview({ id: "late-preview", paths: { thumbnail: null } });
  await Promise.resolve();
  expect(session?.getSnapshot().image?.id ?? null).toBe(
    totalCount ? `effective-${totalCount}` : null,
  );
  expect(session?.getSnapshot().resources.dataRequests).toBe(0);
});

it("refreshes an empty browsing set from the first page when images become available", async () => {
  const page = vi.fn().mockResolvedValueOnce({ totalCount: 0, images: [] });
  const controller = viewer({ data: { page, image: async () => null } });
  controller.open(entry, "clicked");
  controller.refresh(entry, "empty");
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot().position).toBe(0),
  );
  page.mockResolvedValueOnce({
    totalCount: 1,
    images: [{ id: "returned", paths: { thumbnail: null } }],
  });
  controller.refresh(entry, "returned");
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      refreshing: false,
      position: 1,
      image: { id: "returned" },
    }),
  );
  expect(page.mock.calls.at(-1)?.[0].filter.page).toBe(1);
});

it("offers only retry and close when the initial known-count page fails", async () => {
  const controller = viewer({
    data: {
      page: async () => {
        throw new Error("Offline");
      },
      image: async () => null,
    },
  });
  controller.open({ ...entry, images: [], targetPosition: 61 }, "");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().dataStatus).toBe("failed"),
  );
  expect(
    session?.dispatch({ type: "toggle-information", source: "button" }),
  ).toBe("ignored");
  expect(session?.dispatch({ type: "next", source: "button" })).toBe("ignored");
  expect(session?.dispatch({ type: "retry-data", source: "button" })).toBe(
    "accepted",
  );
});

it("follows repeated count reductions during refresh before committing a valid last position", async () => {
  const page = vi
    .fn()
    .mockResolvedValueOnce({ totalCount: 55, images: [] })
    .mockResolvedValueOnce({ totalCount: 2, images: [] })
    .mockResolvedValueOnce({
      totalCount: 2,
      images: [
        { id: "first", paths: { thumbnail: null } },
        { id: "last", paths: { thumbnail: null } },
      ],
    });
  const controller = viewer({ data: { page, image: async () => null } });
  const start = {
    ...entry,
    variables: { ...entry.variables, filter: { page: 3, per_page: 60 } },
  };
  controller.open(start, "clicked");
  const session = controller.getSession();
  controller.refresh(start, "shrinking");
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshing: false,
      position: 2,
      totalCount: 2,
      image: { id: "last" },
    }),
  );
  expect(page.mock.calls.map(([variables]) => variables.filter.page)).toEqual([
    3, 2, 1,
  ]);
});

it("keeps only the last replacement and the real offset within a bounded initial fragment", async () => {
  let finish!: () => void;
  const acquire = vi.fn(
    () => () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const controller = viewer({ acquire });
  controller.open(entry, "clicked");
  const images = Array.from({ length: 1501 }, (_, index) => ({
    id: `large-${index}`,
    paths: { thumbnail: null },
  }));
  const large = {
    ...entry,
    listId: "large",
    totalCount: 9000,
    variables: { filter: { page: 2, per_page: 2000 }, image_filter: {} },
    imageOffset: 100,
    images,
  };
  controller.open(large, "large-1");
  controller.open(large, "large-1499");
  finish();
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      image: { id: "large-1499" },
      position: 3600,
    }),
  );
  expect(
    controller.getSession()?.getSnapshot().resources.cachedRecords,
  ).toBeLessThanOrEqual(1000);
  expect(
    controller.getSession()?.getSnapshot().entry.images.length,
  ).toBeLessThanOrEqual(1000);
  expect(acquire).toHaveBeenCalledTimes(2);
});

it("refreshes after a saved rating participates in ordering but only merges unrelated writes", async () => {
  const page = vi.fn(
    () =>
      new Promise<{ totalCount: number; images: EntrySnapshot["images"] }>(
        () => {},
      ),
  );
  const controller = viewer({
    data: { page, image: async () => null },
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async (id) => ({ id, rating100: 1 }),
      synchronize() {},
      failure() {},
    },
  });
  const unrelated = {
    ...entry,
    variables: {
      ...entry.variables,
      filter: { ...entry.variables.filter, sort: "path" },
    },
  };
  controller.open(unrelated, "clicked");
  let session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    source: "rating",
    value: "4",
    system: "stars",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.rating100).toBe(80),
  );
  expect(page).not.toHaveBeenCalled();
  session?.close("unmount");
  controller.open(entry, "clicked");
  session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    source: "rating",
    value: "3",
    system: "stars",
  });
  await vi.waitFor(() => expect(session?.getSnapshot().refreshing).toBe(true));
  expect(page).toHaveBeenCalledOnce();
  expect(session?.getSnapshot().ratingEditable).toBe(true);
  expect(
    session?.dispatch({
      type: "set-rating",
      source: "rating",
      value: "2",
      system: "stars",
    }),
  ).toBe("ignored");
});

it("merges a failed rating recovery without treating it as a successful collection change", async () => {
  const page = vi.fn(() => new Promise<never>(() => {}));
  const failure = vi.fn();
  const controller = viewer({
    data: { page, image: async () => null },
    metadata: {
      rate: async () => {
        throw new Error("Offline");
      },
      rating: async (id) => ({ id, rating100: 1 }),
      synchronize() {},
      failure,
    },
  });
  controller.open(entry, "clicked");
  const session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    source: "rating",
    value: "4",
    system: "stars",
  });
  await vi.waitFor(() => expect(failure).toHaveBeenCalled());
  expect(session?.getSnapshot()).toMatchObject({
    refreshing: false,
    collectionVersion: 1,
    image: { id: "clicked", rating100: 1 },
  });
  expect(page).not.toHaveBeenCalled();
});

it("preserves the transition image and newer writes while an older refresh read finishes", async () => {
  let save!: (value: { id: string; rating100: number }) => void;
  let read!: (value: {
    totalCount: number;
    images: EntrySnapshot["images"];
  }) => void;
  const start = {
    ...entry,
    totalCount: 1,
    variables: {
      filter: { page: 1, per_page: 1, sort: "path" },
      image_filter: {},
    },
  };
  const controller = viewer({
    metadata: {
      rate: () =>
        new Promise((resolve) => {
          save = resolve;
        }),
      rating: async (id) => ({ id, rating100: 1 }),
      synchronize() {},
      failure() {},
    },
    data: {
      page: () =>
        new Promise((resolve) => {
          read = resolve;
        }),
      image: async () => null,
    },
  });
  controller.open(start, "clicked");
  const session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    source: "rating",
    value: "4",
    system: "stars",
  });
  controller.refresh(start, "external");
  save({ id: "clicked", rating100: 80 });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshing: true,
      image: { id: "clicked", rating100: 80 },
    }),
  );
  read({
    totalCount: 1,
    images: [{ id: "clicked", rating100: 1, paths: { thumbnail: null } }],
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshing: false,
      image: { id: "clicked", rating100: 80 },
    }),
  );
});

it("opens unknown initial data as cancellable loading and rejects late page results after close", async () => {
  let resolve!: (value: {
    totalCount: number;
    images: EntrySnapshot["images"];
  }) => void;
  let signal: AbortSignal | undefined;
  const controller = viewer({
    data: {
      page: (_variables, incoming) => {
        signal = incoming;
        return new Promise((done) => {
          resolve = done;
        });
      },
      image: async () => null,
    },
  });
  expect(
    controller.open(
      { ...entry, images: [], totalCount: null, targetPosition: 86 },
      "",
    ).status,
  ).toBe("accepted");
  const session = controller.getSession();
  expect(session?.getSnapshot()).toMatchObject({
    dataStatus: "loading",
    totalCountKnown: false,
    position: 86,
    image: null,
  });
  session?.close("unmount");
  expect(signal?.aborted).toBe(true);
  resolve({ totalCount: 1, images: [{ id: "late", paths: {} }] });
  await Promise.resolve();
  expect(controller.getSession()).toBeNull();
});

it("retries unknown initial data and atomically resolves the target and total without reopening", async () => {
  const pending: Array<{
    resolve(value: {
      totalCount: number;
      images: EntrySnapshot["images"];
    }): void;
    reject(error: Error): void;
  }> = [];
  const acquire = vi.fn(() => () => {});
  const controller = viewer({
    acquire,
    data: {
      page: () =>
        new Promise((resolve, reject) => pending.push({ resolve, reject })),
      image: async () => null,
    },
  });
  const request = {
    ...entry,
    totalCount: null,
    images: [],
    targetPosition: 86,
  };
  controller.open(request, "");
  const session = controller.getSession();
  expect(controller.open({ ...request, generation: 2 }, "").status).toBe(
    "ignored",
  );
  pending[0]?.reject(new Error("Offline"));
  await vi.waitFor(() =>
    expect(session?.getSnapshot().dataStatus).toBe("failed"),
  );
  expect(session?.getSnapshot().totalCountKnown).toBe(false);
  session?.dispatch({ type: "retry-data", source: "button" });
  pending[1]?.resolve({ totalCount: 2, images: [] });
  await vi.waitFor(() => expect(pending).toHaveLength(3));
  pending[2]?.resolve({
    totalCount: 2,
    images: [
      { id: "first", paths: { thumbnail: null } },
      { id: "last", paths: { thumbnail: null } },
    ],
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      totalCountKnown: true,
      totalCount: 2,
      position: 2,
      image: { id: "last" },
    }),
  );
  expect(controller.getSession()).toBe(session);
  expect(acquire).toHaveBeenCalledOnce();
});

it("starts each session with information closed and ignores duplicate opens after ordinary host renders", () => {
  const controller = viewer({ viewport: () => ({ width: 1440, height: 900 }) });
  controller.open(entry, "clicked");
  const session = controller.getSession();
  expect(session?.getSnapshot().informationOpen).toBe(false);
  session?.dispatch({ type: "toggle-information", source: "button" });
  expect(controller.open({ ...entry, generation: 9 }, "clicked").status).toBe(
    "ignored",
  );
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot().informationOpen).toBe(true);
});

it("reuses a ready thumbnail by image and resource identity across refreshed positions", async () => {
  const requests: string[] = [];
  const responses: Array<
    (value: { totalCount: number; images: EntrySnapshot["images"] }) => void
  > = [];
  const original = {
    id: "clicked",
    paths: { thumbnail: "/clicked" },
    visual_files: [{ id: "file-a", width: 10, height: 10 }],
  };
  const controller = viewer({
    thumbnail: {
      request: async (url) => {
        requests.push(url);
        return new Response(new Uint8Array([1]));
      },
      decode: async () => ({
        url: "data:ready",
        width: 10,
        height: 10,
        release() {},
      }),
    },
    data: {
      page: () => new Promise((resolve) => responses.push(resolve)),
      image: async () => null,
    },
  });
  const start = {
    ...entry,
    totalCount: 1,
    variables: { filter: { page: 1, per_page: 1 }, image_filter: {} },
    images: [original],
  };
  controller.open(start, "clicked");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.status).toBe("ready"),
  );
  controller.refresh(start, "other");
  responses[0]?.({
    totalCount: 1,
    images: [{ id: "other", paths: { thumbnail: "/other" } }],
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.id).toBe("other"),
  );
  expect(session?.getSnapshot().media.fallbackUrl).not.toBe("data:ready");
  controller.refresh(start, "original");
  responses[1]?.({ totalCount: 1, images: [original] });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.status).toBe("ready"),
  );
  expect(requests.filter((url) => url === "/clicked")).toHaveLength(1);
  controller.refresh(start, "new-file");
  responses[2]?.({
    totalCount: 1,
    images: [
      { ...original, visual_files: [{ id: "file-b", width: 10, height: 10 }] },
    ],
  });
  await vi.waitFor(() =>
    expect(requests.filter((url) => url === "/clicked")).toHaveLength(2),
  );
});

it("reuses a ready original across refresh while retaining at most three originals", async () => {
  const requests: string[] = [];
  const responses: Array<
    (value: { totalCount: number; images: EntrySnapshot["images"] }) => void
  > = [];
  const image = (id: string) => ({
    id,
    paths: { thumbnail: null, image: `/${id}` },
    visual_files: [{ id: `file-${id}`, width: 10, height: 10 }],
  });
  const original = image("clicked");
  const start = {
    ...entry,
    totalCount: 1,
    variables: { filter: { page: 1, per_page: 1 }, image_filter: {} },
    images: [original],
  };
  const controller = viewer({
    thumbnail: {
      request: async (url) => {
        requests.push(url);
        return new Response(new Uint8Array([1]));
      },
      decode: async () => ({
        url: "data:ready",
        width: 10,
        height: 10,
        release() {},
      }),
    },
    data: {
      page: () => new Promise((resolve) => responses.push(resolve)),
      image: async () => null,
    },
  });
  controller.open(start, "clicked");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.display).toBe("original"),
  );
  for (const id of ["other", "clicked", "third", "fourth", "fifth"]) {
    controller.refresh(start, id);
    responses.at(-1)?.({ totalCount: 1, images: [image(id)] });
    await vi.waitFor(() =>
      expect(session?.getSnapshot()).toMatchObject({
        image: { id },
        media: { display: "original" },
      }),
    );
    expect(
      session?.getSnapshot().media.resources.retainedOriginals,
    ).toBeLessThanOrEqual(3);
  }
  expect(requests.filter((url) => url === "/clicked")).toHaveLength(1);
});

it("refreshes the browsing set atomically at the same position and rejects superseded results", async () => {
  const requests: Array<{
    variables: EntrySnapshot["variables"];
    signal: AbortSignal;
    resolve(value: {
      totalCount: number;
      images: EntrySnapshot["images"];
    }): void;
  }> = [];
  const controller = viewer({
    data: {
      page: (variables, signal) =>
        new Promise((resolve) => requests.push({ variables, signal, resolve })),
      image: async () => null,
    },
  });
  controller.open(entry, "clicked");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-information", source: "button" });
  const query = {
    ...entry,
    variables: {
      ...entry.variables,
      filter: { ...entry.variables.filter, q: "new" },
    },
  };
  expect(controller.refresh(query, "query:new")).toBe("accepted");
  expect(session?.getSnapshot()).toMatchObject({
    refreshing: true,
    image: { id: "clicked" },
    position: 61,
    totalCount: 140,
    informationOpen: true,
  });
  expect(session?.dispatch({ type: "next", source: "button" })).toBe("ignored");
  expect(controller.refresh(query, "query:new")).toBe("ignored");
  expect(requests).toHaveLength(1);
  controller.refresh(query, "members:2");
  expect(requests[0]?.signal.aborted).toBe(true);
  expect(requests[1]?.variables.filter).toMatchObject({
    page: 2,
    per_page: 50,
    q: "new",
  });
  const images = Array.from({ length: 50 }, (_, index) => ({
    id: `new-${index + 51}`,
    paths: { thumbnail: null },
  }));
  requests[1]?.resolve({ totalCount: 150, images });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshing: false,
      position: 61,
      totalCount: 150,
      image: { id: "new-61" },
    }),
  );
  requests[0]?.resolve({ totalCount: 0, images: [] });
  await Promise.resolve();
  expect(controller.getSession()).toBe(session);
  expect(session?.getSnapshot()).toMatchObject({
    position: 61,
    totalCount: 150,
    image: { id: "new-61" },
  });
});

it("clamps a refreshed position to the new last image and keeps failed refreshes closed to navigation until retry", async () => {
  const pending: Array<{
    page: number;
    resolve(value: {
      totalCount: number;
      images: EntrySnapshot["images"];
    }): void;
    reject(error: Error): void;
  }> = [];
  const controller = viewer({
    data: {
      page: (variables) =>
        new Promise((resolve, reject) =>
          pending.push({ page: variables.filter.page, resolve, reject }),
        ),
      image: async () => null,
    },
  });
  controller.open(entry, "clicked");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-slideshow", source: "button" });
  controller.refresh(entry, "removed");
  pending[0]?.resolve({ totalCount: 2, images: [] });
  await vi.waitFor(() => expect(pending[1]?.page).toBe(1));
  expect(session?.getSnapshot()).toMatchObject({
    position: 61,
    totalCount: 140,
    image: { id: "clicked" },
    slideshow: { playing: true, paused: true },
  });
  pending[1]?.reject(new Error("Offline"));
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshFailed: true,
      slideshow: { playing: false },
    }),
  );
  expect(
    session?.dispatch({ type: "jump", position: 1, source: "position" }),
  ).toBe("ignored");
  expect(session?.dispatch({ type: "retry-data", source: "button" })).toBe(
    "accepted",
  );
  pending[2]?.resolve({ totalCount: 2, images: [] });
  await vi.waitFor(() => expect(pending[3]?.page).toBe(1));
  pending[3]?.resolve({
    totalCount: 2,
    images: [
      { id: "first", paths: { thumbnail: null } },
      { id: "last", paths: { thumbnail: null } },
    ],
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      refreshing: false,
      position: 2,
      totalCount: 2,
      image: { id: "last" },
      slideshow: { playing: false },
    }),
  );
  controller.refresh(entry, "empty");
  pending[4]?.resolve({ totalCount: 0, images: [] });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "empty",
      image: null,
      totalCount: 0,
      position: 0,
    }),
  );
});

it("replaces a captured gallery preview with the effective page and latest count", async () => {
  const controller = viewer({
    data: {
      image: async () => null,
      page: async () => ({
        totalCount: 2,
        images: [
          { id: "page-first", paths: { thumbnail: null } },
          { id: "page-second", paths: { thumbnail: null } },
        ],
      }),
    },
  });
  controller.open(
    {
      ...entry,
      source: { scopeId: "gallery-list", kind: "galleries", galleryId: "15" },
      intent: "gallery-scrubber",
      targetPosition: 2,
      totalCount: 3,
      variables: {
        ...entry.variables,
        filter: { page: 1, per_page: 50, sort: "path" },
      },
      imageOffset: 0,
      images: [
        { id: "captured-first", paths: { thumbnail: null } },
        { id: "captured", paths: { thumbnail: null } },
      ],
    },
    "captured",
  );
  expect(controller.getSession()?.getSnapshot().image?.id).toBe("captured");
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot()).toMatchObject({
      position: 2,
      totalCount: 2,
      image: { id: "page-second" },
    }),
  );
  controller.getSession()?.dispatch({ type: "previous", source: "button" });
  expect(controller.getSession()?.getSnapshot().image?.id).toBe("page-first");
});
