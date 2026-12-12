import { expect, it, vi } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

const images = (count: number): ViewerImage[] =>
  Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    paths: {
      thumbnail: `/thumb/${index + 1}`,
      image: `/original/${index + 1}`,
    },
    visual_files: [
      {
        __typename: "ImageFile",
        id: `file-${index + 1}`,
        width: 100,
        height: 100,
      },
    ],
  }));

function entry(records: readonly ViewerImage[]): EntrySnapshot {
  return {
    listId: "media-prefetch",
    generation: 1,
    kind: "images",
    variables: {
      filter: { page: 1, per_page: records.length },
      image_filter: {},
    },
    totalCount: records.length,
    images: records,
  };
}

it("preloads 51 different circular thumbnail neighbors with bounded download slots", async () => {
  const requests: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: (url) => {
        requests.push(url);
        return new Promise<Response>(() => {});
      },
      decode: async () => {
        throw new Error("Downloads are pending.");
      },
    },
  });
  controller.open(entry(images(100)), "1");
  const session = controller.getSession();
  try {
    expect(requests.filter((url) => url.startsWith("/thumb/"))).toEqual([
      "/thumb/1",
      "/thumb/2",
      "/thumb/100",
      "/thumb/3",
    ]);
    expect(
      session
        ?.getSnapshot()
        .media.thumbnails.map((item) => item.imageId)
        .sort(),
    ).toEqual(
      [...images(26), ...images(100).slice(75)].map((image) => image.id).sort(),
    );
    expect(session?.getSnapshot().media.resources).toMatchObject({
      pendingThumbnailRequests: 4,
      queuedThumbnailRequests: 47,
      pendingOriginalRequests: 2,
      queuedOriginalRequests: 1,
    });
  } finally {
    session?.close("unmount");
  }
});

it("downloads current and neighboring originals while only decoding one original at a time", async () => {
  const decodes: string[] = [];
  const ready = new Map<string, () => void>();
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        new Response(url, {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        }),
      decode: async (blob) => {
        const url = blob.type.replace("image", "").replaceAll("-", "/");
        if (url.startsWith("/original/")) {
          decodes.push(url);
          await new Promise<void>((resolve) => ready.set(url, resolve));
        }
        return { url: `data:${url}`, width: 100, height: 100, release() {} };
      },
    },
  });
  controller.open(entry(images(3)), "1");
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(
        session
          ?.getSnapshot()
          .media.thumbnails.every((item) => item.status === "ready"),
      ).toBe(true),
    );
    expect(decodes).toEqual(["/original/1"]);
    ready.get("/original/1")?.();
    await vi.waitFor(() =>
      expect(decodes).toEqual(["/original/1", "/original/2"]),
    );
    ready.get("/original/2")?.();
    await vi.waitFor(() =>
      expect(decodes).toEqual(["/original/1", "/original/2", "/original/3"]),
    );
    ready.get("/original/3")?.();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.resources.pendingDecodes).toBe(0),
    );
  } finally {
    session?.close("unmount");
    for (const finish of ready.values()) finish();
  }
});

it("reuses cached thumbnails outside the active window without imposing a media count limit", async () => {
  const requested: string[] = [];
  const released: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) => {
        requested.push(url);
        return new Response(new Uint8Array([1]), {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        });
      },
      decode: async (blob) => ({
        url: `data:${blob.type}`,
        width: 1,
        height: 1,
        release: () => released.push(blob.type),
      }),
    },
  });
  controller.open(
    entry(
      images(60).map((image) => ({
        ...image,
        paths: { ...image.paths, image: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(
        session
          ?.getSnapshot()
          .media.thumbnails.filter((item) => item.status === "ready"),
      ).toHaveLength(51),
    );
    session?.dispatch({ type: "jump", position: 30, source: "position" });
    await vi.waitFor(() =>
      expect(
        session
          ?.getSnapshot()
          .media.thumbnails.filter((item) => item.status === "ready"),
      ).toHaveLength(51),
    );
    expect(released).toEqual([]);
    expect(requested).toHaveLength(60);
    session?.dispatch({ type: "jump", position: 1, source: "position" });
    expect(session?.getSnapshot().media.display).toBe("thumbnail");
    expect(requested.filter((url) => url === "/thumb/1")).toHaveLength(1);
    session?.close("unmount");
    expect(released).toHaveLength(60);
  } finally {
    session?.close("unmount");
  }
});

it("prefetches missing circular data through the shared two slots and replaces a distant queue", () => {
  const pages: { page: number; signal: AbortSignal }[] = [];
  const records = images(200);
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: (variables, signal) => {
        pages.push({ page: variables.filter.page, signal });
        return new Promise(() => {});
      },
      image: async () => {
        throw new Error("Known images have complete media fields.");
      },
    },
    thumbnail: {
      request: () => new Promise(() => {}),
      decode: async () => {
        throw new Error("Downloads are pending.");
      },
    },
  });
  controller.open({ ...entry(records), images: records.slice(0, 1) }, "1");
  const session = controller.getSession();
  try {
    expect(pages.map((request) => request.page)).toEqual([1, 4]);
    expect(session?.getSnapshot().resources.dataRequests).toBe(2);
    session?.dispatch({ type: "jump", position: 100, source: "position" });
    expect(pages.slice(0, 2).every((request) => request.signal.aborted)).toBe(
      true,
    );
    expect(pages.slice(2).map((request) => request.page)).toEqual([2, 3]);
    expect(session?.getSnapshot().resources).toMatchObject({
      dataRequests: 2,
      queuedDataRequests: 0,
    });
  } finally {
    session?.close("unmount");
  }
});

it("keeps aggregate thumbnail pixel estimates within 64 MiB and protects the current image", async () => {
  const peaks: number[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:large-thumbnail",
        width: 4096,
        height: 2048,
        release() {},
      }),
    },
  });
  controller.open(
    entry(
      images(3).map((image) => ({
        ...image,
        paths: { ...image.paths, image: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  session?.subscribe(() =>
    peaks.push(session.getSnapshot().media.resources.thumbnailDecodedBytes),
  );
  try {
    await vi.waitFor(() =>
      expect(
        (session?.getSnapshot().media.resources.pendingRequests ?? 0) +
          (session?.getSnapshot().media.resources.pendingDecodes ?? 0),
      ).toBe(0),
    );
    expect(Math.max(...peaks)).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(session?.getSnapshot().media.display).toBe("thumbnail");
  } finally {
    session?.close("unmount");
  }
});

it("accounts for actual bytes across simultaneous thumbnail downloads within 32 MiB", async () => {
  const chunk = new Uint8Array(10 * 1024 * 1024);
  const peaks: number[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () =>
        new Response(chunk, { headers: { "content-length": "1" } }),
      decode: async () => ({
        url: "data:thumbnail",
        width: 1,
        height: 1,
        release() {},
      }),
    },
  });
  controller.open(
    entry(
      images(5).map((image) => ({
        ...image,
        paths: { ...image.paths, image: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  session?.subscribe(() =>
    peaks.push(session.getSnapshot().media.resources.thumbnailBytes),
  );
  try {
    await vi.waitFor(() =>
      expect(
        (session?.getSnapshot().media.resources.pendingRequests ?? 0) +
          (session?.getSnapshot().media.resources.pendingDecodes ?? 0),
      ).toBe(0),
    );
    expect(Math.max(...peaks)).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(session?.getSnapshot().media.display).toBe("thumbnail");
  } finally {
    session?.close("unmount");
  }
});

it("admits an oversized current original alone and relinquishes the exception when it becomes a neighbor", async () => {
  const requested: string[] = [];
  const released: string[] = [];
  const records = images(3).map((image, index) => ({
    ...image,
    paths: { thumbnail: null, image: image.paths.image },
    visual_files: [
      {
        ...image.visual_files?.[0],
        width: index === 0 ? 16384 : 100,
        height: index === 0 ? 16384 : 100,
      },
    ],
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) => {
        requested.push(url);
        return new Response(new Uint8Array([1]), {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        });
      },
      decode: async (blob) => ({
        url: `data:${blob.type}`,
        width: blob.type.endsWith("-1") ? 16384 : 100,
        height: blob.type.endsWith("-1") ? 16384 : 100,
        release: () => released.push(blob.type),
      }),
    },
  });
  controller.open(entry(records), "1");
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    expect(requested).toEqual(["/original/1"]);
    expect(session?.getSnapshot().media.resources).toMatchObject({
      originalDecodedBytes: 1073741824,
      currentOriginalOversized: true,
    });
    session?.dispatch({ type: "next", source: "button" });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    expect(released).toContain("image-original-1");
    expect(requested.filter((url) => url === "/original/1")).toHaveLength(1);
    expect(session?.getSnapshot().media.resources.originalDecodedBytes).toBe(
      80000,
    );
    expect(
      session?.getSnapshot().media.resources.currentOriginalOversized,
    ).toBe(false);
  } finally {
    session?.close("unmount");
  }
});

it("pauses original work without showing failed cancellation and releases a late decode before resuming", async () => {
  let finish!: () => void;
  let decoding = false;
  let lateReleased = false;
  const signals: AbortSignal[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url, signal) => {
        if (url.startsWith("/original/")) signals.push(signal);
        return new Response(new Uint8Array([1]), {
          headers: {
            "content-type": url.startsWith("/original/")
              ? "image/original"
              : "image/thumbnail",
          },
        });
      },
      decode: async (blob) => {
        if (blob.type === "image/original" && !decoding) {
          decoding = true;
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
          return {
            url: "data:late",
            width: 100,
            height: 100,
            release() {
              lateReleased = true;
            },
          };
        }
        return {
          url: `data:${blob.type}`,
          width: 100,
          height: 100,
          release() {},
        };
      },
    },
  });
  controller.open(entry(images(2)), "1");
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.original.decode).toBe("loading"),
    );
    expect(
      session?.dispatch({
        type: "set-originals-paused",
        paused: true,
        source: "filmstrip",
      }),
    ).toBe("accepted");
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    finish();
    await vi.waitFor(() => expect(lateReleased).toBe(true));
    expect(session?.getSnapshot().media).toMatchObject({
      display: "thumbnail",
      originalsPaused: true,
      original: { failure: null },
    });
    session?.dispatch({ type: "next", source: "button" });
    expect(signals).toHaveLength(2);
    session?.dispatch({
      type: "set-originals-paused",
      paused: false,
      source: "filmstrip",
    });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    expect(signals).toHaveLength(4);
  } finally {
    finish?.();
    session?.close("unmount");
  }
});

it("prioritizes visible thumbnails ahead of queued neighbors after current downloads", async () => {
  const requested: string[] = [];
  const pending = new Map<string, (response: Response) => void>();
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: (url) => {
        requested.push(url);
        return new Promise<Response>((resolve) => pending.set(url, resolve));
      },
      decode: async () => ({
        url: "data:thumbnail",
        width: 1,
        height: 1,
        release() {},
      }),
    },
  });
  controller.open(
    entry(
      images(60).map((image) => ({
        ...image,
        paths: { ...image.paths, image: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    expect(
      session?.dispatch({
        type: "set-visible-media",
        imageIds: ["20", "21"],
        source: "layout",
      }),
    ).toBe("accepted");
    pending.get("/thumb/2")?.(new Response(new Uint8Array([1])));
    await vi.waitFor(() => expect(requested).toHaveLength(5));
    expect(requested[4]).toBe("/thumb/20");
  } finally {
    session?.close("unmount");
  }
});

it("queues a current original retry behind occupied download slots without exceeding two requests", async () => {
  let attempts = 0;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) => {
        if (url === "/original/1" && ++attempts === 1)
          throw new Error("Download failed.");
        return new Promise<Response>(() => {});
      },
      decode: async () => {
        throw new Error("Downloads are pending.");
      },
    },
  });
  controller.open(
    entry(
      images(3).map((image) => ({
        ...image,
        paths: { ...image.paths, thumbnail: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.original.status).toBe("failed"),
    );
    expect(session?.getSnapshot().media.resources.pendingOriginalRequests).toBe(
      2,
    );
    expect(
      session?.dispatch({
        type: "retry-media",
        target: "original",
        source: "button",
      }),
    ).toBe("accepted");
    expect(attempts).toBe(1);
    expect(session?.getSnapshot().media.resources).toMatchObject({
      pendingOriginalRequests: 2,
      queuedOriginalRequests: 1,
    });
    expect(session?.getSnapshot().media.original.retrying).toBe(true);
    expect(
      session?.dispatch({
        type: "retry-media",
        target: "original",
        source: "button",
      }),
    ).toBe("ignored");
  } finally {
    session?.close("unmount");
  }
});

it("reserves known thumbnail pixels before browser decoding can exceed the shared budget", async () => {
  const png = new Uint8Array(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  png.set([73, 72, 68, 82], 12);
  new DataView(png.buffer).setUint32(16, 4096);
  new DataView(png.buffer).setUint32(20, 2048);
  const decodes: (() => void)[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => new Response(png),
      decode: async () => {
        await new Promise<void>((resolve) => decodes.push(resolve));
        return {
          url: "data:known-size",
          width: 4096,
          height: 2048,
          release() {},
        };
      },
    },
  });
  controller.open(
    entry(
      images(3).map((image) => ({
        ...image,
        paths: { ...image.paths, image: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.resources.pendingRequests).toBe(0),
    );
    expect(decodes).toHaveLength(2);
    expect(session?.getSnapshot().media.resources.thumbnailDecodedBytes).toBe(
      64 * 1024 * 1024,
    );
  } finally {
    session?.close("unmount");
    for (const finish of decodes) finish();
  }
});

it("waits for an uncancellable original decoder before starting another after a distant jump", async () => {
  const decodes: string[] = [];
  let finish!: () => void;
  let released = false;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        new Response(new Uint8Array([1]), {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        }),
      decode: async (blob) => {
        decodes.push(blob.type);
        if (blob.type === "image-original-1")
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        return {
          url: `data:${blob.type}`,
          width: 100,
          height: 100,
          release() {
            if (blob.type === "image-original-1") released = true;
          },
        };
      },
    },
  });
  controller.open(
    entry(
      images(5).map((image) => ({
        ...image,
        paths: { ...image.paths, thumbnail: null },
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() => expect(decodes).toEqual(["image-original-1"]));
    session?.dispatch({ type: "jump", position: 3, source: "position" });
    await vi.waitFor(() =>
      expect(
        session?.getSnapshot().media.resources.pendingOriginalRequests,
      ).toBe(0),
    );
    expect(decodes).toEqual(["image-original-1"]);
    finish();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.url).toBe("data:image-original-3"),
    );
    expect(released).toBe(true);
  } finally {
    finish?.();
    session?.close("unmount");
  }
});

it("releases cached media when its image data is evicted from the bounded browsing set", async () => {
  const all = images(1100).map((image) => ({
    ...image,
    paths: { ...image.paths, image: null },
  }));
  const released: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: async (variables) => ({
        totalCount: all.length,
        images: all.slice(
          (variables.filter.page - 1) * 50,
          variables.filter.page * 50,
        ),
      }),
      image: async (id) => all.find((image) => image.id === id) ?? null,
    },
    thumbnail: {
      request: async (url) =>
        new Response(new Uint8Array([1]), {
          headers: { "content-type": `image${url.replaceAll("/", "-")}` },
        }),
      decode: async (blob) => ({
        url: `data:${blob.type}`,
        width: 1,
        height: 1,
        release: () => released.push(blob.type),
      }),
    },
  });
  controller.open(
    { ...entry(all.slice(0, 1000)), totalCount: all.length },
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("thumbnail"),
    );
    session?.dispatch({ type: "jump", position: 1050, source: "position" });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("thumbnail"),
    );
    expect(
      session?.getSnapshot().entry.images.some((image) => image.id === "1"),
    ).toBe(false);
    expect(released).toContain("image-thumb-1");
    expect(session?.getSnapshot().resources.cachedRecords).toBe(1000);
  } finally {
    session?.close("unmount");
  }
});

it("merges shared resources across a small browsing set instead of requesting duplicate circular neighbors", async () => {
  let requests = 0;
  let releases = 0;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => {
        requests++;
        return new Response(new Uint8Array([1]));
      },
      decode: async () => ({
        url: "data:shared",
        width: 100,
        height: 100,
        release() {
          releases++;
        },
      }),
    },
  });
  const [first] = images(1);
  if (!first) throw new Error("The fixture is missing.");
  controller.open(entry([first, { ...first, id: "2" }]), "1");
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    expect(requests).toBe(2);
    expect(session?.getSnapshot().media.thumbnails).toHaveLength(2);
    session?.dispatch({ type: "next", source: "button" });
    expect(session?.getSnapshot().media.display).toBe("original");
    expect(requests).toBe(2);
    session?.close("unmount");
    session?.close("unmount");
    expect(releases).toBe(2);
  } finally {
    session?.close("unmount");
  }
});

it("retains the main media when a newer total leaves its browsing position outside the set", async () => {
  const records = images(60);
  const pages = new Map<
    number,
    (page: { totalCount: number; images: ViewerImage[] }) => void
  >();
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: (variables) =>
        new Promise((resolve) => pages.set(variables.filter.page, resolve)),
      image: async () => null,
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:retained",
        width: 100,
        height: 100,
        release() {},
      }),
    },
  });
  controller.open(
    { ...entry(records), imageOffset: 59, images: records.slice(59) },
    "60",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    pages.get(1)?.({ totalCount: 10, images: records.slice(0, 10) });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().positionValid).toBe(false),
    );
    expect(session?.getSnapshot()).toMatchObject({
      image: { id: "60" },
      media: { display: "original", url: "data:retained" },
    });
  } finally {
    session?.close("unmount");
  }
});

it("releases the previous resource when field completion changes a thumbnail URL", async () => {
  let complete!: (image: ViewerImage) => void;
  let released = 0;
  const first = images(1)[0];
  if (!first) throw new Error("The fixture is missing.");
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      image: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
      page: async () => ({ totalCount: 1, images: [] }),
    },
    thumbnail: {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:thumbnail",
        width: 100,
        height: 100,
        release() {
          released++;
        },
      }),
    },
  });
  controller.open(entry([{ ...first, paths: { thumbnail: "/old" } }]), "1");
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("thumbnail"),
    );
    complete({ ...first, paths: { thumbnail: "/new", image: null } });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().dataStatus).toBe("ready"),
    );
    expect(released).toBe(1);
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.resources.cachedThumbnails).toBe(1),
    );
  } finally {
    session?.close("unmount");
  }
});

it("cancels neighbors with unknown dimensions when the current header reveals an oversized original", async () => {
  const png = new Uint8Array(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  png.set([73, 72, 68, 82], 12);
  new DataView(png.buffer).setUint32(16, 16384);
  new DataView(png.buffer).setUint32(20, 16384);
  let neighbor: AbortSignal | undefined;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url, signal) => {
        if (url === "/original/1") return new Response(png);
        neighbor = signal;
        return new Promise<Response>(() => {});
      },
      decode: async () => ({
        url: "data:oversized",
        width: 16384,
        height: 16384,
        release() {},
      }),
    },
  });
  controller.open(
    entry(
      images(2).map((image) => ({
        ...image,
        paths: { ...image.paths, thumbnail: null },
        visual_files: [
          { __typename: "ImageFile", id: image.id, width: 0, height: 0 },
        ],
      })),
    ),
    "1",
  );
  const session = controller.getSession();
  try {
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    expect(neighbor?.aborted).toBe(true);
    expect(session?.getSnapshot().media.resources).toMatchObject({
      originalDecodedBytes: 1073741824,
      currentOriginalOversized: true,
      pendingOriginalRequests: 0,
    });
  } finally {
    session?.close("unmount");
  }
});
