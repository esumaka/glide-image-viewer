import { describe, expect, it, vi } from "vitest";
import { createBrowserThumbnailBoundary } from "../src/host/browser/thumbnail";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "images-1",
  generation: 1,
  kind: "images",
  variables: {
    filter: {
      q: "portrait",
      page: 2,
      per_page: 25,
      sort: "random_12345",
      direction: "DESC",
    },
    image_filter: { organized: true },
  },
  totalCount: 72,
  images: [
    { id: "a", title: "First image", paths: { thumbnail: "/a.jpg" } },
    { id: "b", title: "Clicked image", paths: { thumbnail: "/b.jpg" } },
  ],
};

describe("viewer session", () => {
  it("aborts an in-progress exit on unmount and makes its completion harmless to the next session", async () => {
    let finishExit: (() => void) | undefined;
    let exitSignal: AbortSignal | undefined;
    let released = 0;
    const controller = createViewerController(
      {
        acquire: () => () => {
          released += 1;
        },
      },
      {
        exit: (_snapshot, signal) => {
          exitSignal = signal;
          return new Promise<void>((resolve) => {
            finishExit = resolve;
          });
        },
      },
    );
    controller.open(entry, "b");
    const old = controller.getSession();
    old?.close("button");
    controller.open(entry, "a");
    old?.close("unmount");
    expect(exitSignal?.aborted).toBe(true);
    expect(controller.getSession()).toBeNull();
    expect(released).toBe(1);
    controller.open(entry, "a");
    const current = controller.getSession();
    finishExit?.();
    await Promise.resolve();
    expect(controller.getSession()).toBe(current);
    expect(released).toBe(1);
    current?.close("unmount");
  });

  it("converges after a rejected external exit animation", async () => {
    let released = 0;
    const controller = createViewerController(
      {
        acquire: () => () => {
          released += 1;
        },
      },
      {
        exit: async () => {
          throw new Error("Animation interrupted");
        },
      },
    );
    controller.open(entry, "a");
    const session = controller.getSession();
    session?.close("button");
    await vi.waitFor(() => expect(controller.getSession()).toBeNull());
    session?.close("error");
    expect(released).toBe(1);
    expect(session?.getSnapshot()).toMatchObject({
      status: "closed",
      entry: { images: [] },
      media: {
        resources: {
          pendingRequests: 0,
          thumbnailBytes: 0,
          thumbnailDecodedBytes: 0,
        },
      },
    });
  });

  it("reports a timed-out request even when the external request ignores cancellation", async () => {
    vi.useFakeTimers();
    try {
      const controller = createViewerController({
        acquire: () => () => {},
        thumbnail: {
          request: () => new Promise(() => {}),
          decode: async () => {
            throw new Error("No response");
          },
        },
      });
      controller.open(entry, "b");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(controller.getSession()?.getSnapshot().media).toMatchObject({
        status: "failed",
        resources: { pendingRequests: 0 },
      });
      controller.getSession()?.close("unmount");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("immediately converges when unmounted during the closing notification", () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    let released = 0;
    let animations = 0;
    try {
      const controller = createViewerController(
        {
          acquire: () => () => {
            released += 1;
          },
          thumbnail: {
            request: (_url, signal) => {
              requestSignal = signal;
              return new Promise(() => {});
            },
            decode: async () => {
              throw new Error("No response");
            },
          },
        },
        {
          exit: () => {
            animations += 1;
            return new Promise(() => {});
          },
        },
      );
      controller.open(entry, "b");
      const session = controller.getSession();
      session?.subscribe(() => {
        if (session.getSnapshot().status === "closing") {
          controller.open(entry, "a");
          session.close("unmount");
        }
      });
      session?.close("button");
      expect(controller.getSession()).toBeNull();
      expect(session?.getSnapshot()).toMatchObject({
        status: "closed",
        media: { resources: { pendingRequests: 0 } },
      });
      expect(requestSignal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(released).toBe(1);
      expect(animations).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects commands during exit, retains the visible media, and opens only the last pending request", async () => {
    let finishExit: (() => void) | undefined;
    let releasedMedia = 0;
    let releasedBrowser = 0;
    const controller = createViewerController(
      {
        acquire: () => () => {
          releasedBrowser += 1;
        },
        thumbnail: {
          request: async () => new Response(new Uint8Array([1, 2, 3])),
          decode: async () => ({
            url: "data:image/jpeg;base64,AQID",
            width: 128,
            height: 96,
            release() {
              releasedMedia += 1;
            },
          }),
        },
      },
      {
        exit: () =>
          new Promise<void>((resolve) => {
            finishExit = resolve;
          }),
      },
    );
    controller.open(entry, "b");
    const old = controller.getSession();
    await vi.waitFor(() =>
      expect(
        old
          ?.getSnapshot()
          .media.thumbnails.filter((item) => item.status === "ready"),
      ).toHaveLength(2),
    );
    old?.close("button");
    expect(old?.getSnapshot()).toMatchObject({
      status: "closing",
      media: { url: "data:image/jpeg;base64,AQID" },
    });
    expect(old?.dispatch({ type: "close", source: "button" })).toBe("ignored");
    controller.open(entry, "a");
    controller.open({ ...entry, generation: 2 }, "b");
    expect(controller.getSession()).toBe(old);
    expect(releasedMedia).toBe(0);
    expect(releasedBrowser).toBe(0);
    finishExit?.();
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot()).toMatchObject({
        status: "open",
        image: { id: "b" },
        entry: { generation: 2 },
      }),
    );
    expect(releasedMedia).toBe(2);
    expect(releasedBrowser).toBe(1);
    const current = controller.getSession();
    old?.close("unmount");
    expect(controller.getSession()).toBe(current);
    current?.close("unmount");
  });

  it.each([
    "download",
    "decoded",
  ])("rejects a thumbnail exceeding its %s budget", async (kind) => {
    let released = false;
    const controller = createViewerController({
      acquire: () => () => {},
      thumbnail: {
        request: async () =>
          new Response(
            new Uint8Array(kind === "download" ? 32 * 1024 * 1024 + 1 : 3),
            { headers: { "content-length": "3" } },
          ),
        decode: async () => ({
          url: "data:image/jpeg;base64,AQID",
          width: 5000,
          height: 5000,
          release() {
            released = true;
          },
        }),
      },
    });
    controller.open(entry, "b");
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot().media).toMatchObject({
        status: "failed",
        url: null,
        resources: {
          thumbnailBytes: 0,
          thumbnailDecodedBytes: 0,
          pendingRequests: 0,
        },
      }),
    );
    expect(released).toBe(kind === "decoded");
    controller.getSession()?.close("button");
  });

  it("times out an external thumbnail request and cancels it on close", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    try {
      const controller = createViewerController({
        acquire: () => () => {},
        thumbnail: {
          request: (_url, currentSignal) => {
            signal = currentSignal;
            return new Promise((_resolve, reject) =>
              currentSignal.addEventListener(
                "abort",
                () => reject(new Error("Cancelled")),
                { once: true },
              ),
            );
          },
          decode: async () => {
            throw new Error("No downloaded thumbnail");
          },
        },
      });
      controller.open(entry, "b");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(signal?.aborted).toBe(true);
      expect(controller.getSession()?.getSnapshot().media.status).toBe(
        "failed",
      );
      controller.getSession()?.close("button");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("presents the thumbnail with a URL permitted by Stash image CSP", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/jpeg" },
      }),
    );
    const image = document.createElement("img");
    Object.defineProperties(image, {
      naturalWidth: { value: 128 },
      naturalHeight: { value: 96 },
      src: {
        get() {
          return image.getAttribute("src") ?? "";
        },
        set(value: string) {
          image.setAttribute("src", value);
          queueMicrotask(() =>
            image.dispatchEvent(
              new Event(
                value.startsWith("data:image/jpeg;base64,") ? "load" : "error",
              ),
            ),
          );
        },
      },
    });
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag) =>
      tag === "img" ? image : originalCreate(tag),
    );
    const controller = createViewerController({
      acquire: () => () => {},
      thumbnail: createBrowserThumbnailBoundary(document),
    });
    controller.open(entry, "b");
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot().media).toMatchObject({
        status: "ready",
        url: "data:image/jpeg;base64,AQID",
      }),
    );
    controller.getSession()?.close("button");
  });

  it("opens the clicked image using the committed entry and closes once", () => {
    let released = 0;
    const controller = createViewerController({
      acquire: () => () => {
        released += 1;
      },
    });
    const result = controller.open(entry, "b");
    expect(result.status).toBe("accepted");
    const session = controller.getSession();
    expect(session?.getSnapshot()).toMatchObject({
      status: "open",
      image: { id: "b", paths: { thumbnail: "/b.jpg" } },
      position: 27,
      totalCount: 72,
      entry: { variables: { filter: { sort: "random_12345" } } },
    });
    session?.close("button");
    session?.close("escape");
    expect(controller.getSession()).toBeNull();
    expect(released).toBe(1);
  });

  it("ignores the same entry and image and detaches the readonly entry from host data", () => {
    const controller = createViewerController({ acquire: () => () => {} });
    controller.open(entry, "b");
    const first = controller.getSession();
    expect(controller.open(entry, "b").status).toBe("ignored");
    expect(controller.getSession()).toBe(first);
    expect(Object.isFrozen(first?.getSnapshot().entry.variables.filter)).toBe(
      true,
    );
    expect(first?.getSnapshot().entry).not.toBe(entry);
  });

  it("rejects unreliable positions without destroying an active session", () => {
    const controller = createViewerController({ acquire: () => () => {} });
    controller.open(entry, "b");
    const first = controller.getSession();
    expect(controller.open({ ...entry, totalCount: 26 }, "b").status).toBe(
      "invalid",
    );
    expect(
      controller.open(
        {
          ...entry,
          variables: {
            ...entry.variables,
            filter: { ...entry.variables.filter, sort: "random" },
          },
        },
        "b",
      ).status,
    ).toBe("invalid");
    expect(controller.getSession()).toBe(first);
  });

  it("leaves no active session when required browser capability acquisition fails", () => {
    const controller = createViewerController({
      acquire: () => {
        throw new Error("Unavailable browser capability");
      },
    });
    expect(controller.open(entry, "b").status).toBe("invalid");
    expect(controller.getSession()).toBeNull();
  });

  it("shows the bounded thumbnail and releases late media after closing", async () => {
    let resolveDecode:
      | ((value: {
          url: string;
          width: number;
          height: number;
          release(): void;
        }) => void)
      | undefined;
    let released = false;
    const controller = createViewerController({
      acquire: () => () => {},
      thumbnail: {
        request: async () => new Response(new Uint8Array([1, 2, 3])),
        decode: () =>
          new Promise((resolve) => {
            resolveDecode = resolve;
          }),
      },
    });
    controller.open(entry, "b");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const session = controller.getSession();
    expect(session?.getSnapshot().media.status).toBe("loading");
    session?.close("button");
    resolveDecode?.({
      url: "blob:late",
      width: 128,
      height: 96,
      release() {
        released = true;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(released).toBe(true);
    expect(session?.getSnapshot().media).toMatchObject({
      url: null,
      resources: {
        thumbnailBytes: 0,
        thumbnailDecodedBytes: 0,
        pendingRequests: 0,
      },
    });
  });

  it("keeps at most 1000 initial records nearest the clicked position", () => {
    const images = Array.from({ length: 1500 }, (_, index) => ({
      id: String(index + 1),
      paths: {},
    }));
    const controller = createViewerController({ acquire: () => () => {} });
    controller.open(
      {
        ...entry,
        variables: { ...entry.variables, filter: { page: 1, per_page: 1500 } },
        images,
        totalCount: 1500,
      },
      "1400",
    );
    const snapshot = controller.getSession()?.getSnapshot();
    expect(snapshot?.position).toBe(1400);
    expect(snapshot?.entry.images).toHaveLength(1000);
    expect(snapshot?.entry.images[0]?.id).toBe("501");
    expect(snapshot?.entry.images[999]?.id).toBe("1500");
  });
});

it("publishes one settled selection snapshot for synchronous media and visible-window updates", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "selection-transaction",
      generation: 1,
      kind: "images",
      totalCount: 30,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 30 }, (_, index) => ({
        id: String(index + 1),
        paths: {},
        visual_files: [{ width: 1600, height: 900 }],
      })),
    },
    "15",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  const changes: { position: number; imageId?: string; selectedX?: number }[] =
    [];
  const unsubscribe = session.subscribe(() => {
    const state = session.getSnapshot();
    changes.push({
      position: state.position,
      imageId: state.image?.id,
      selectedX: state.filmstrip.items.find(
        (item) => item.position === state.position,
      )?.x,
    });
  });
  try {
    expect(
      session.dispatch({
        type: "select-filmstrip",
        position: 16,
        source: "filmstrip",
      }),
    ).toBe("accepted");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ position: 16, imageId: "16" });
    const state = session.getSnapshot();
    const selected = state.filmstrip.items.find((item) => item.position === 16);
    expect(selected).toBeDefined();
    expect((selected?.x ?? 0) + (selected?.width ?? 0) / 2).toBe(
      state.filmstrip.center,
    );
  } finally {
    unsubscribe();
    session.close("unmount");
  }
});
