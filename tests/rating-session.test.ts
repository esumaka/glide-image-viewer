import { expect, it, vi } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "ratings",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 2 }, image_filter: {} },
  totalCount: 2,
  images: [
    {
      id: "a",
      title: "First image",
      rating100: 85,
      paths: { thumbnail: null },
    },
    {
      id: "b",
      title: "Second image",
      rating100: null,
      paths: { thumbnail: null },
    },
  ],
};

it("saves a precise star rating through the browsing session and synchronizes the same host image", async () => {
  const host = new Map<string, number | null>();
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: ({ id, rating100 }) => host.set(id, rating100),
      failure: () => {},
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  expect(
    session?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    }),
  ).toBe("accepted");
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.rating100).toBe(96),
  );
  expect(host.get("a")).toBe(96);
  expect(host.has("b")).toBe(false);
  session?.close("unmount");
});

it("times out an unknown write once, restores the server rating, and ignores its late result", async () => {
  vi.useFakeTimers();
  try {
    let finish:
      | ((fields: { id: string; rating100: number | null }) => void)
      | undefined;
    let signal: AbortSignal | undefined;
    let attempts = 0;
    const host = new Map<string, number | null>();
    const notices: boolean[] = [];
    const controller = createViewerController({
      acquire: () => () => {},
      metadata: {
        rate: (_id, _rating, requestSignal) => {
          attempts++;
          signal = requestSignal;
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
        rating: async (id) => ({ id, rating100: 60 }),
        synchronize: ({ id, rating100 }) => host.set(id, rating100),
        failure: (_image, recovered) => notices.push(recovered),
      },
    });
    controller.open(entry, "a");
    const session = controller.getSession();
    session?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session?.getSnapshot()).toMatchObject({
      image: { rating100: 60 },
      ratingWrite: { status: "failed", pending: 0 },
    });
    expect(signal?.aborted).toBe(true);
    expect(attempts).toBe(1);
    expect(notices).toEqual([true]);
    finish?.({ id: "a", rating100: 96 });
    await Promise.resolve();
    expect(host.get("a")).toBe(60);
    session?.close("unmount");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("protects a saved image absent from a later session cache when that session's older page finally arrives", async () => {
  let finishWrite:
    | ((fields: { id: string; rating100: number | null }) => void)
    | undefined;
  let finishPage:
    | ((value: { totalCount: number; images: ViewerImage[] }) => void)
    | undefined;
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: () =>
        new Promise((resolve) => {
          finishPage = resolve;
        }),
      image: async (id) => ({
        id,
        paths: { thumbnail: null },
        rating100: null,
      }),
    },
    metadata: {
      rate: () =>
        new Promise((resolve) => {
          finishWrite = resolve;
        }),
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  controller.open(entry, "a");
  controller.getSession()?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  controller.getSession()?.close("unmount");
  controller.open(
    {
      ...entry,
      variables: { ...entry.variables, filter: { page: 2, per_page: 50 } },
      totalCount: 100,
      images: [{ id: "b", paths: { thumbnail: null } }],
    },
    "b",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "previous", source: "button" });
  finishWrite?.({ id: "a", rating100: 96 });
  await Promise.resolve();
  finishPage?.({
    totalCount: 100,
    images: Array.from({ length: 50 }, (_, index) => ({
      id: index === 0 ? "a" : `page-${index}`,
      paths: { thumbnail: null },
      rating100: 85,
    })),
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.id).toBe("page-49"),
  );
  session?.dispatch({ type: "jump", position: 1, source: "position" });
  expect(session?.getSnapshot().image).toMatchObject({
    id: "a",
    rating100: 96,
  });
  session?.close("unmount");
  expect(session?.getSnapshot().resources.metadataVersions).toBe(0);
});

it("accepts useful fields from an older read without replacing a newly saved rating in the session or host cards", async () => {
  let finishRead: ((image: ViewerImage) => void) | undefined;
  const host = new Map<string, number | null>();
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 2, images: [] }),
      image: () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    },
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: ({ id, rating100 }) => host.set(id, rating100),
      failure: () => {},
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-information", source: "button" });
  session?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.rating100).toBe(96),
  );
  finishRead?.({
    id: "a",
    rating100: 85,
    details: "Still useful metadata",
    paths: { thumbnail: null },
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.details).toBe("Still useful metadata"),
  );
  expect(session?.getSnapshot().image?.rating100).toBe(96);
  expect(host.get("a")).toBe(96);
  session?.close("unmount");
});

it("recovers a failed rating from the server before continuing the queue and reports the original image after closing", async () => {
  const host = new Map<string, number | null>();
  const notices: { id: string; recovered: boolean }[] = [];
  let recover:
    | ((value: { id: string; rating100: number | null }) => void)
    | undefined;
  let attempts = 0;
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: {
      rate: async (id, rating100) => {
        attempts++;
        if (attempts === 1) throw new Error("Offline");
        return { id, rating100 };
      },
      rating: () =>
        new Promise((resolve) => {
          recover = resolve;
        }),
      synchronize: ({ id, rating100 }) => host.set(id, rating100),
      failure: ({ id }, recovered) => notices.push({ id, recovered }),
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  session?.dispatch({
    type: "set-rating",
    value: "2",
    system: "stars",
    source: "rating",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().ratingWrite).toEqual({
      status: "recovering",
      pending: 2,
      targetRating100: 40,
    }),
  );
  expect(attempts).toBe(1);
  session?.close("unmount");
  recover?.({ id: "a", rating100: 60 });
  await vi.waitFor(() => expect(host.get("a")).toBe(40));
  expect(notices).toEqual([{ id: "a", recovered: true }]);
  expect(attempts).toBe(2);
  expect(session?.getSnapshot().resources.dataRequests).toBe(0);
});

it("keeps same-image submissions in order while another image and a later session remain usable", async () => {
  const requests: {
    id: string;
    rating100: number | null;
    resolve(value: { id: string; rating100: number | null }): void;
  }[] = [];
  const host = new Map<string, number | null>();
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: {
      rate: (id, rating100) =>
        new Promise((resolve) => requests.push({ id, rating100, resolve })),
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: ({ id, rating100 }) => host.set(id, rating100),
      failure: () => {},
    },
  });
  controller.open(entry, "a");
  const first = controller.getSession();
  first?.dispatch({
    type: "set-rating",
    value: "1",
    system: "stars",
    source: "rating",
  });
  first?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  expect(first?.getSnapshot().ratingWrite).toEqual({
    status: "saving",
    pending: 2,
    targetRating100: 96,
  });
  expect(first?.getSnapshot().resources.metadataVersions).toBe(1);
  expect(requests.map(({ rating100 }) => rating100)).toEqual([20]);
  first?.dispatch({ type: "next", source: "button" });
  first?.dispatch({
    type: "set-rating",
    value: "2",
    system: "stars",
    source: "rating",
  });
  expect(requests.map(({ id }) => id)).toEqual(["a", "b"]);
  first?.close("unmount");
  controller.open(entry, "b");
  const second = controller.getSession();
  requests[0]?.resolve({ id: "a", rating100: 20 });
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[2]).toMatchObject({ id: "a", rating100: 96 });
  requests[2]?.resolve({ id: "a", rating100: 96 });
  requests[1]?.resolve({ id: "b", rating100: 40 });
  await vi.waitFor(() =>
    expect(second?.getSnapshot().image).toMatchObject({
      id: "b",
      rating100: 40,
    }),
  );
  second?.dispatch({ type: "previous", source: "button" });
  expect(second?.getSnapshot().image).toMatchObject({ id: "a", rating100: 96 });
  expect(host.get("a")).toBe(96);
  expect(first?.getSnapshot().status).toBe("closed");
  second?.close("unmount");
});

it("validates decimal precision and range before saving the rounded percentage or an explicit clear", async () => {
  const saved: (number | null)[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: {
      rate: async (id, rating100) => {
        saved.push(rating100);
        return { id, rating100 };
      },
      rating: async (id) => ({ id, rating100: 85 }),
      synchronize: () => {},
      failure: () => {},
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  for (const value of [
    "4.211",
    "1e0",
    "0x2",
    " 4",
    "4 ",
    "-1",
    ".5",
    "5.",
    "0",
    "0.01",
    "5.01",
    "bad",
  ]) {
    expect(
      session?.dispatch({
        type: "set-rating",
        value,
        system: "stars",
        source: "rating",
      }),
      value,
    ).toBe("invalid");
  }
  for (const [value, system] of [
    ["4.21", "stars"],
    ["8.55", "decimal"],
    ["", "stars"],
  ] as const) {
    expect(
      session?.dispatch({
        type: "set-rating",
        value,
        system,
        source: "rating",
      }),
    ).toBe("accepted");
    await Promise.resolve();
  }
  await vi.waitFor(() => expect(saved).toEqual([84, 86, null]));
  expect(session?.getSnapshot().image?.rating100).toBeNull();
  session?.close("unmount");
});

it("releases field versions with evicted browsing records instead of retaining every rated image", async () => {
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async (id) => ({ id, rating100: null }),
      synchronize: () => {},
      failure: () => {},
    },
    data: {
      page: async () => ({
        totalCount: 1500,
        images: Array.from({ length: 50 }, (_, index) => ({
          id: String(1001 + index),
          paths: { thumbnail: null },
        })),
      }),
      image: async (id) => ({ id, paths: { thumbnail: null } }),
    },
  });
  controller.open(
    {
      ...entry,
      totalCount: 1500,
      variables: { ...entry.variables, filter: { page: 1, per_page: 1000 } },
      images: Array.from({ length: 1000 }, (_, index) => ({
        id: String(index + 1),
        rating100: null,
        paths: { thumbnail: null },
      })),
    },
    "1",
  );
  const session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.rating100).toBe(96),
  );
  expect(session?.getSnapshot().resources.metadataVersions).toBe(1);
  session?.dispatch({ type: "jump", position: 1001, source: "position" });
  await vi.waitFor(() => expect(session?.getSnapshot().image?.id).toBe("1001"));
  expect(session?.getSnapshot().resources).toMatchObject({
    cachedRecords: 1000,
    metadataVersions: 0,
  });
  session?.close("unmount");
  expect(session?.getSnapshot().resources.metadataVersions).toBe(0);
});
