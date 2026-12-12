import {
  ApolloClient,
  ApolloLink,
  gql,
  InMemoryCache,
  Observable,
} from "@apollo/client";
import { expect, it, vi } from "vitest";
import { createHostDataBoundary } from "../src/host/stash/data";
import { createHostMetadataBoundary } from "../src/host/stash/writes";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "o-count",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 2 }, image_filter: {} },
  totalCount: 2,
  images: [
    {
      id: "a",
      title: "First synthetic image",
      paths: {},
      rating100: 85,
      o_counter: 2,
    },
    {
      id: "b",
      title: "Second synthetic image",
      paths: {},
      rating100: 40,
      o_counter: 0,
    },
  ],
};

it("uses one atomic request per accepted click and displays the returned count instead of a local delta", async () => {
  const requests: string[] = [];
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          requests.push(operation.operationName);
          observer.next({ data: { imageIncrementO: 9 } });
          observer.complete();
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    expect(
      session?.dispatch({ type: "increment-o-count", source: "o-count" }),
    ).toBe("accepted");
    await vi.waitFor(() =>
      expect(session?.getSnapshot().image?.o_counter).toBe(9),
    );
    expect(requests).toEqual(["GlideViewerIncrementO"]);
    expect(session?.getSnapshot().image?.rating100).toBe(85);
  } finally {
    session?.close("unmount");
    client.stop();
  }
});

it("rereads host cards and performer, studio-depth and global aggregates when an external writer already reached zero", async () => {
  const query = gql`query HostOCounts {
    findImages { images { id rating100 o_counter } }
    findPerformers { performers { id name o_counter } }
    findStudios { studios { id name o_counter o_counter_all: o_counter(depth: -1) } }
    stats { total_o_count }
  }`;
  const unrelated = gql`query HostUnrelatedTags { findTags { tags { id name } } }`;
  const data = (changed: boolean) => ({
    findImages: {
      __typename: "FindImagesResultType",
      images: [
        {
          __typename: "Image",
          id: "a",
          rating100: 85,
          o_counter: changed ? 0 : 2,
        },
      ],
    },
    findPerformers: {
      __typename: "FindPerformersResultType",
      performers: [
        {
          __typename: "Performer",
          id: "p",
          name: "Actor",
          o_counter: changed ? 20 : 22,
        },
      ],
    },
    findStudios: {
      __typename: "FindStudiosResultType",
      studios: [
        {
          __typename: "Studio",
          id: "s",
          name: "Parent studio",
          o_counter: 13,
          o_counter_all: changed ? 53 : 55,
        },
      ],
    },
    stats: {
      __typename: "StatsResultType",
      total_o_count: changed ? 100 : 102,
    },
  });
  const cache = new InMemoryCache();
  cache.writeQuery({ query, data: data(false) });
  cache.writeQuery({
    query: unrelated,
    data: { findTags: { tags: [{ id: "t", name: "Keep this cache" }] } },
  });
  let unrelatedRequests = 0;
  const mutations: string[] = [];
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerDecrementO") {
            mutations.push(operation.operationName);
            observer.next({ data: { imageDecrementO: 0 } });
          } else if (operation.operationName === "HostOCounts") {
            observer.next({ data: data(true) });
          } else {
            unrelatedRequests++;
            observer.next({ data: { findTags: { tags: [] } } });
          }
          observer.complete();
        }),
    ),
  });
  const watching = client.watchQuery({ query }).subscribe({ next: () => {} });
  const otherWatching = client
    .watchQuery({ query: unrelated })
    .subscribe({ next: () => {} });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    expect(
      session?.dispatch({ type: "decrement-o-count", source: "o-count" }),
    ).toBe("accepted");
    await vi.waitFor(() =>
      expect(client.readQuery({ query })).toEqual(data(true)),
    );
    expect(session?.getSnapshot().image?.o_counter).toBe(0);
    expect(
      session?.dispatch({ type: "decrement-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(
      session?.dispatch({ type: "reset-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(mutations).toEqual(["GlideViewerDecrementO"]);
    expect(unrelatedRequests).toBe(0);
    expect(client.readQuery({ query: unrelated })).toMatchObject({
      findTags: { tags: [{ name: "Keep this cache" }] },
    });
  } finally {
    session?.close("unmount");
    watching.unsubscribe();
    otherWatching.unsubscribe();
    client.stop();
  }
});
it("never resends an unknown atomic write and resumes queued clicks only after an explicit successful recovery", async () => {
  vi.useFakeTimers();
  const attempts: string[] = [];
  const notices: { id: string; recovered: boolean; field?: string }[] = [];
  let readable = false;
  let server = 6;
  let signal: AbortSignal | undefined;
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerIncrementO") {
            attempts.push(operation.operationName);
            signal = operation.getContext().fetchOptions.signal;
            if (attempts.length === 1) return;
            server++;
            observer.next({ data: { imageIncrementO: server } });
          } else {
            if (!readable) {
              observer.error(new Error("Offline recovery"));
              return;
            }
            observer.next({
              data: {
                findImage: { __typename: "Image", id: "a", o_counter: server },
              },
            });
          }
          observer.complete();
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      (image, recovered, field) =>
        notices.push({ id: image.id, recovered, field }),
    ),
  });
  const first = controller.open(entry, "a").session;
  try {
    first?.dispatch({ type: "increment-o-count", source: "o-count" });
    first?.dispatch({ type: "increment-o-count", source: "o-count" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signal?.aborted).toBe(true);
    expect(first?.getSnapshot().oCountWrite).toEqual({
      status: "blocked",
      pending: 1,
    });
    expect(
      first?.dispatch({ type: "increment-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(attempts).toHaveLength(1);
    first?.close("unmount");
    const reopened = controller.open(entry, "a").session;
    readable = true;
    expect(
      reopened?.dispatch({ type: "retry-o-count", source: "o-count" }),
    ).toBe("accepted");
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened?.getSnapshot().image).toMatchObject({
      id: "a",
      rating100: 85,
      o_counter: 7,
    });
    expect(attempts).toHaveLength(2);
    expect(notices).toEqual([
      { id: "a", recovered: false, field: "o_counter" },
    ]);
    reopened?.close("unmount");
    expect(reopened?.getSnapshot().resources.metadataVersions).toBe(0);
    client.stop();
    await vi.runOnlyPendingTimersAsync();
    expect(attempts).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    controller.getSession()?.close("unmount");
    client.stop();
    vi.useRealTimers();
  }
});
it("keeps rating usable when an unrelated O Count recovery is blocked", async () => {
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerRateImage") {
            observer.next({
              data: {
                imageUpdate: { __typename: "Image", id: "a", rating100: 40 },
              },
            });
            observer.complete();
          } else observer.error(new Error("O Count connection failed"));
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().oCountWrite.status).toBe("blocked"),
    );
    expect(
      session?.dispatch({
        type: "set-rating",
        value: "2",
        system: "stars",
        source: "rating",
      }),
    ).toBe("accepted");
    await vi.waitFor(() =>
      expect(session?.getSnapshot().image?.rating100).toBe(40),
    );
    expect(
      session?.dispatch({ type: "increment-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(session?.getSnapshot().oCountWrite.status).toBe("blocked");
  } finally {
    session?.close("unmount");
    client.stop();
  }
});
it("serializes interleaved atomic clicks and ratings per image while another image and closing remain independent", async () => {
  const requests: {
    name: string;
    id: string;
    signal: AbortSignal;
    finish(value: number): void;
  }[] = [];
  const cache = new InMemoryCache();
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          const name = operation.operationName;
          const id = operation.variables.id ?? operation.variables.input.id;
          requests.push({
            name,
            id,
            signal: operation.getContext().fetchOptions.signal,
            finish(value) {
              observer.next({
                data:
                  name === "GlideViewerRateImage"
                    ? {
                        imageUpdate: {
                          __typename: "Image",
                          id,
                          rating100: value,
                        },
                      }
                    : {
                        [name === "GlideViewerIncrementO"
                          ? "imageIncrementO"
                          : name === "GlideViewerDecrementO"
                            ? "imageDecrementO"
                            : "imageResetO"]: value,
                      },
              });
              observer.complete();
            },
          });
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    for (const type of [
      "increment-o-count",
      "decrement-o-count",
      "reset-o-count",
    ] as const) {
      expect(session?.dispatch({ type, source: "o-count" })).toBe("accepted");
      if (type === "increment-o-count")
        session?.dispatch({
          type: "set-rating",
          value: "4.8",
          system: "stars",
          source: "rating",
        });
    }
    session?.dispatch({ type: "next", source: "button" });
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    expect(requests.map(({ name, id }) => [name, id])).toEqual([
      ["GlideViewerIncrementO", "a"],
      ["GlideViewerIncrementO", "b"],
    ]);
    requests[1]?.finish(1);
    await vi.waitFor(() =>
      expect(session?.getSnapshot().image?.o_counter).toBe(1),
    );
    session?.close("unmount");
    expect(requests.every((request) => !request.signal.aborted)).toBe(true);
    requests[0]?.finish(8);
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2]?.name).toBe("GlideViewerRateImage");
    requests[2]?.finish(96);
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    requests[3]?.finish(0);
    await vi.waitFor(() => expect(requests).toHaveLength(5));
    requests[4]?.finish(0);
    await vi.waitFor(() =>
      expect(cache.extract()["Image:a"]).toMatchObject({
        rating100: 96,
        o_counter: 0,
      }),
    );
    const reopened = controller.open(
      {
        ...entry,
        images: entry.images.map((image) =>
          image.id === "a" ? { ...image, rating100: 96, o_counter: 0 } : image,
        ),
      },
      "a",
    ).session;
    expect(reopened?.getSnapshot().image).toMatchObject({
      id: "a",
      rating100: 96,
      o_counter: 0,
    });
    expect(cache.extract()["Image:b"]).toMatchObject({ o_counter: 1 });
    await vi.waitFor(() =>
      expect(reopened?.getSnapshot().oCountWrite.pending).toBe(0),
    );
    reopened?.close("unmount");
    expect(reopened?.getSnapshot().resources.metadataVersions).toBe(0);
  } finally {
    controller.getSession()?.close("unmount");
    client.stop();
  }
});

it("keeps both saved fields when old no-cache metadata arrives and still accepts useful information", async () => {
  let finishRead: (() => void) | undefined;
  const cache = new InMemoryCache();
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerImage") {
            finishRead = () => {
              observer.next({
                data: {
                  findImage: {
                    __typename: "Image",
                    id: "a",
                    paths: { thumbnail: null, image: null },
                    visual_files: [],
                    rating100: 85,
                    o_counter: 2,
                    details: "Useful late description",
                  },
                },
              });
              observer.complete();
            };
            return;
          }
          observer.next({
            data:
              operation.operationName === "GlideViewerRateImage"
                ? {
                    imageUpdate: {
                      __typename: "Image",
                      id: "a",
                      rating100: 96,
                    },
                  }
                : { imageIncrementO: 9 },
          });
          observer.complete();
        }),
    ),
  });
  const api = {
    GQL: {
      FindImagesDocument: gql`query HostPages { findImages { count images { id } } }`,
      FindImageDocument: gql`query HostImage { findImage { id } }`,
    },
    utils: { StashService: { getClient: () => client } },
  };
  const controller = createViewerController({
    acquire: () => () => {},
    data: createHostDataBoundary(api),
    metadata: createHostMetadataBoundary(api, () => {}),
  });
  const session = controller.open(entry, "a").session;
  try {
    session?.dispatch({ type: "toggle-information", source: "button" });
    session?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    });
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().image).toMatchObject({
        rating100: 96,
        o_counter: 9,
      }),
    );
    finishRead?.();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().image?.details).toBe(
        "Useful late description",
      ),
    );
    expect(session?.getSnapshot().image).toMatchObject({
      rating100: 96,
      o_counter: 9,
    });
    expect(cache.extract()["Image:a"]).toMatchObject({
      rating100: 96,
      o_counter: 9,
    });
  } finally {
    session?.close("unmount");
    client.stop();
  }
});

it("does not let an earlier aggregate refresh overwrite a later write to another image sharing the same performer", async () => {
  const query = gql`query SharedOCounts { findImages { images { id rating100 o_counter } } findPerformers { performers { id o_counter } } stats { total_o_count } }`;
  const counts = { a: 0, b: 0 };
  const data = () => ({
    findImages: {
      images: ["a", "b"].map((id) => ({
        __typename: "Image",
        id,
        rating100: 85,
        o_counter: counts[id as "a" | "b"],
      })),
    },
    findPerformers: {
      performers: [
        {
          __typename: "Performer",
          id: "p",
          o_counter: counts.a + counts.b + 10,
        },
      ],
    },
    stats: { total_o_count: counts.a + counts.b + 100 },
  });
  const cache = new InMemoryCache();
  cache.writeQuery({ query, data: data() });
  let refreshes = 0;
  let pending = 0;
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerIncrementO") {
            counts[operation.variables.id as "a" | "b"]++;
            observer.next({ data: { imageIncrementO: 1 } });
            observer.complete();
            return;
          }
          refreshes++;
          pending++;
          const snapshot = data();
          let active = true;
          const timer = setTimeout(
            () => {
              active = false;
              pending--;
              observer.next({ data: snapshot });
              observer.complete();
            },
            refreshes === 1 ? 100 : 10,
          );
          return () => {
            clearTimeout(timer);
            if (active) {
              active = false;
              pending--;
            }
          };
        }),
    ),
  });
  const watching = client.watchQuery({ query }).subscribe({ next: () => {} });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    await vi.waitFor(() => expect(refreshes).toBe(1));
    session?.dispatch({ type: "next", source: "button" });
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    session?.close("unmount");
    await vi.waitFor(() => expect(refreshes).toBe(2));
    await vi.waitFor(() => expect(pending).toBe(0));
    expect(client.readQuery({ query })).toMatchObject({
      findImages: {
        images: [
          { id: "a", o_counter: 1 },
          { id: "b", o_counter: 1 },
        ],
      },
      findPerformers: { performers: [{ o_counter: 12 }] },
      stats: { total_o_count: 102 },
    });
  } finally {
    controller.getSession()?.close("unmount");
    watching.unsubscribe();
    client.stop();
  }
});
it("holds newly submitted ratings behind an explicit O Count recovery without sending a rating twice", async () => {
  let reads = 0;
  let finishRecovery: (() => void) | undefined;
  const ratings: number[] = [];
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          if (operation.operationName === "GlideViewerIncrementO") {
            observer.error(new Error("Unknown count result"));
            return;
          }
          if (operation.operationName === "GlideViewerOCount") {
            if (++reads === 1) {
              observer.error(new Error("Offline recovery"));
              return;
            }
            finishRecovery = () => {
              observer.next({
                data: {
                  findImage: { __typename: "Image", id: "a", o_counter: 6 },
                },
              });
              observer.complete();
            };
            return;
          }
          const rating100 = operation.variables.input.rating100;
          ratings.push(rating100);
          observer.next({
            data: { imageUpdate: { __typename: "Image", id: "a", rating100 } },
          });
          observer.complete();
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  const session = controller.open(entry, "a").session;
  try {
    session?.dispatch({ type: "increment-o-count", source: "o-count" });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().oCountWrite.status).toBe("blocked"),
    );
    session?.dispatch({ type: "retry-o-count", source: "o-count" });
    session?.dispatch({
      type: "set-rating",
      value: "1",
      system: "stars",
      source: "rating",
    });
    session?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    });
    expect(
      session?.dispatch({ type: "increment-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(ratings).toEqual([]);
    finishRecovery?.();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().ratingWrite.pending).toBe(0),
    );
    expect(ratings).toEqual([20, 96]);
    expect(session?.getSnapshot().image).toMatchObject({
      rating100: 96,
      o_counter: 6,
    });
  } finally {
    session?.close("unmount");
    client.stop();
  }
});
