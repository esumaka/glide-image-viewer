import { expect, it, vi } from "vitest";
import { createBrowserThumbnailBoundary } from "../src/host/browser/thumbnail";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

const image: ViewerImage = {
  id: "1",
  title: "Main image",
  paths: { thumbnail: "/thumb/1", image: "/original/1" },
  visual_files: [
    { __typename: "ImageFile", id: "f1", width: 1200, height: 800 },
  ],
};

function entry(images: readonly ViewerImage[] = [image]): EntrySnapshot {
  return {
    listId: "progressive-media",
    generation: 1,
    kind: "images",
    variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
    totalCount: images.length,
    images,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const downloaded = () => new Response(new Uint8Array([1, 2, 3]));

it("keeps placeholder operations disabled even when original dimensions are already known", () => {
  const controller = createViewerController({ acquire: () => () => {} });
  controller.open(entry(), "1");
  const session = controller.getSession();
  session?.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 320,
    height: 240,
  });
  expect(session?.getSnapshot().view).toMatchObject({
    enabled: false,
    zoom: null,
  });
  expect(session?.getSnapshot().media).toMatchObject({
    display: "placeholder",
    dimensions: { width: 1200, height: 800 },
    imageOperationsEnabled: false,
  });
  session?.close("button");
});

it.each([
  "download",
  "decode",
] as const)("does not start media work if closing begins synchronously during a %s notification", async (phase) => {
  vi.useFakeTimers();
  const request = vi.fn(async () => downloaded());
  const decode = vi.fn(async () => ({
    url: "data:unused",
    width: 1,
    height: 1,
    release() {},
  }));
  const controller = createViewerController({
    acquire: (session) => {
      session.subscribe(() => {
        if (session.getSnapshot().media.thumbnail[phase] === "loading")
          session.close("unmount");
      });
      return () => {};
    },
    thumbnail: { request, decode },
  });
  try {
    controller.open(entry(), "1");
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getSession()).toBeNull();
    expect(request).toHaveBeenCalledTimes(phase === "download" ? 0 : 2);
    expect(decode).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    controller.getSession()?.close("unmount");
    vi.useRealTimers();
  }
});

it("keeps the thumbnail visible until the original has decoded", async () => {
  const original = deferred<{
    url: string;
    width: number;
    height: number;
    release(): void;
  }>();
  const released: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: {
            "content-type": url.includes("original")
              ? "image/original"
              : "image/thumbnail",
          },
        }),
      decode: async (blob) =>
        blob.type === "image/original"
          ? original.promise
          : {
              url: "data:thumbnail",
              width: 120,
              height: 80,
              release: () => released.push("thumbnail"),
            },
    },
  });
  // MIME identifies external downloads without replacing internal modules.
  controller.open(entry(), "1");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      display: "thumbnail",
      url: "data:thumbnail",
      original: { status: "loading" },
      dimensions: { width: 1200, height: 800 },
      imageOperationsEnabled: true,
    }),
  );
  original.resolve({
    url: "data:original",
    width: 1200,
    height: 800,
    release: () => released.push("original"),
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      display: "original",
      url: "data:original",
      original: { status: "ready" },
    }),
  );
  session?.close("button");
  expect(released.sort()).toEqual(["original", "thumbnail"]);
});

it("retries a failed original decode without downloading it or its visible thumbnail again", async () => {
  const retry = deferred<{
    url: string;
    width: number;
    height: number;
    release(): void;
  }>();
  let attempts = 0;
  const request = vi.fn(
    async (url: string) =>
      new Response(new Uint8Array([1]), {
        headers: {
          "content-type": url.includes("original")
            ? "image/original"
            : "image/thumbnail",
        },
      }),
  );
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request,
      decode: async (blob) => {
        if (blob.type === "image/original") {
          if (++attempts === 1) throw new Error("Decode failed");
          return retry.promise;
        }
        return { url: "data:thumbnail", width: 120, height: 80, release() {} };
      },
    },
  });
  controller.open(entry(), "1");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      url: "data:thumbnail",
      original: { download: "ready", decode: "failed", status: "failed" },
    }),
  );
  expect(
    session?.dispatch({
      type: "retry-media",
      target: "original",
      source: "button",
    }),
  ).toBe("accepted");
  expect(
    session?.dispatch({
      type: "retry-media",
      target: "original",
      source: "button",
    }),
  ).toBe("ignored");
  expect(session?.getSnapshot().media).toMatchObject({
    url: "data:thumbnail",
    original: { status: "loading", retrying: true },
  });
  retry.resolve({
    url: "data:original",
    width: 1200,
    height: 800,
    release() {},
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.display).toBe("original"),
  );
  expect(request.mock.calls.map(([url]) => url).sort()).toEqual([
    "/original/1",
    "/thumb/1",
  ]);
  session?.close("button");
});

it("rejects a thumbnail that falls back to an oversized PNG before starting browser decode", async () => {
  const header = new Uint8Array(24);
  header.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  header.set([73, 72, 68, 82], 12);
  new DataView(header.buffer).setUint32(16, 4097);
  new DataView(header.buffer).setUint32(20, 4097);
  const decode = vi.fn(async () => ({
    url: "data:too-large",
    width: 4097,
    height: 4097,
    release() {},
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: { request: async () => new Response(header), decode },
  });
  controller.open(
    entry([{ ...image, paths: { thumbnail: "/fallback", image: null } }]),
    "1",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.thumbnail.status).toBe("failed"),
  );
  expect(decode).not.toHaveBeenCalled();
  expect(session?.getSnapshot().media.resources).toMatchObject({
    thumbnailBytes: 0,
    thumbnailDecodedBytes: 0,
  });
  session?.close("button");
});

it("keeps usable ID data and the thumbnail while missing main-file fields fail and retry independently", async () => {
  let attempts = 0;
  const requests: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      page: async () => ({ totalCount: 1, images: [image] }),
      image: async () => {
        if (++attempts === 1) throw new Error("Data unavailable");
        return image;
      },
    },
    thumbnail: {
      request: async (url) => {
        requests.push(url);
        return downloaded();
      },
      decode: async () => ({
        url: "data:loaded",
        width: 1200,
        height: 800,
        release() {},
      }),
    },
  });
  controller.open(
    entry([
      {
        id: "1",
        title: "Available metadata",
        paths: { thumbnail: "/thumb/1" },
      },
    ]),
    "1",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "failed",
      image: { id: "1", title: "Available metadata" },
      media: {
        display: "thumbnail",
        dimensions: null,
        imageOperationsEnabled: false,
      },
    }),
  );
  expect(session?.dispatch({ type: "retry-data", source: "button" })).toBe(
    "accepted",
  );
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "ready",
      media: { display: "original", imageOperationsEnabled: true },
    }),
  );
  expect(requests).toEqual(["/thumb/1", "/original/1"]);
  session?.close("button");
});

it("waits for the browser's original decode promise before replacing the placeholder", async () => {
  const decoding = deferred<void>();
  const node = document.createElement("img");
  Object.defineProperties(node, {
    naturalWidth: { value: 1200 },
    naturalHeight: { value: 800 },
    decode: { value: () => decoding.promise },
    src: {
      get: () => node.getAttribute("src") ?? "",
      set: (url: string) => {
        node.setAttribute("src", url);
        queueMicrotask(() => node.dispatchEvent(new Event("load")));
      },
    },
  });
  const create = document.createElement.bind(document);
  const createSpy = vi
    .spyOn(document, "createElement")
    .mockImplementation((tag) => (tag === "img" ? node : create(tag)));
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(new Uint8Array([1]), {
      headers: { "content-type": "image/jpeg" },
    }),
  );
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: createBrowserThumbnailBoundary(document),
  });
  try {
    controller.open(
      entry([{ ...image, paths: { thumbnail: null, image: "/original/1" } }]),
      "1",
    );
    const session = controller.getSession();
    await vi.waitFor(() =>
      expect(node.src).toMatch(/^data:image\/jpeg;base64,/),
    );
    expect(session?.getSnapshot().media).toMatchObject({
      display: "placeholder",
      original: { decode: "loading" },
    });
    decoding.resolve();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.display).toBe("original"),
    );
    const displayedUrl = node.src;
    session?.close("button");
    expect(node.src).not.toBe(displayedUrl);
    expect(session?.getSnapshot().media.url).toBeNull();
  } finally {
    controller.getSession()?.close("unmount");
    createSpy.mockRestore();
    fetchSpy.mockRestore();
  }
});

it.each([
  [
    "image",
    [
      { __typename: "ImageFile", id: "primary", width: 1200, height: 800 },
      {
        __typename: "VideoFile",
        id: "extra",
        width: 10,
        height: 10,
        video_codec: "h264",
      },
    ],
    true,
  ],
  [
    "gif",
    [
      {
        __typename: "VideoFile",
        id: "primary",
        width: 1200,
        height: 800,
        video_codec: "gif",
      },
    ],
    true,
  ],
  [
    "video",
    [
      {
        __typename: "VideoFile",
        id: "primary",
        width: 1200,
        height: 800,
        video_codec: "h264",
      },
      { __typename: "ImageFile", id: "extra", width: 10, height: 10 },
    ],
    false,
  ],
] as const)("classifies %s from the primary file and only loads image originals", async (kind, files, loadsOriginal) => {
  const requests: string[] = [];
  const released: string[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) => {
        requests.push(url);
        return downloaded();
      },
      decode: async () => ({
        url: "data:media",
        width: 1200,
        height: 800,
        release: () => released.push("released"),
      }),
    },
  });
  controller.open(entry([{ ...image, visual_files: files }]), "1");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      kind,
      display: loadsOriginal ? "original" : "thumbnail",
      imageOperationsEnabled: loadsOriginal,
    }),
  );
  expect(requests.sort()).toEqual(
    loadsOriginal ? ["/original/1", "/thumb/1"] : ["/thumb/1"],
  );
  session?.close("button");
  expect(released).toHaveLength(loadsOriginal ? 2 : 1);
});

it("shows a no-file record without downloading its constructed paths or claiming deletion", () => {
  const request = vi.fn(async () => downloaded());
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request,
      decode: async () => {
        throw new Error("No file");
      },
    },
  });
  controller.open(entry([{ ...image, visual_files: [] }]), "1");
  const session = controller.getSession();
  expect(session?.getSnapshot()).toMatchObject({
    dataStatus: "ready",
    image: { id: "1" },
    media: { kind: "no-file", display: "placeholder", dimensions: null },
  });
  expect(request).not.toHaveBeenCalled();
  expect(
    session?.dispatch({
      type: "retry-media",
      target: "failed",
      source: "button",
    }),
  ).toBe("ignored");
  session?.close("button");
});

it("uses decoded original dimensions when metadata is unknown, never thumbnail dimensions", async () => {
  const original = deferred<Response>();
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        url.includes("original") ? original.promise : downloaded(),
      decode: async () => ({
        url: "data:media",
        width: 1600,
        height: 900,
        release() {},
      }),
    },
  });
  controller.open(
    entry([
      {
        ...image,
        visual_files: [
          { __typename: "ImageFile", id: "f1", width: 0, height: 0 },
        ],
      },
    ]),
    "1",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.display).toBe("thumbnail"),
  );
  expect(session?.getSnapshot().media).toMatchObject({
    dimensions: null,
    imageOperationsEnabled: false,
  });
  original.resolve(downloaded());
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      dimensions: { width: 1600, height: 900 },
      imageOperationsEnabled: true,
    }),
  );
  session?.close("button");
});

it("allows the current original above 512 MiB and releases it when navigating away", async () => {
  let released = 0;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => downloaded(),
      decode: async () => ({
        url: "data:huge",
        width: 16384,
        height: 16384,
        release: () => {
          released++;
        },
      }),
    },
  });
  controller.open(
    entry([
      { ...image, paths: { thumbnail: null, image: "/huge" } },
      { id: "2", paths: { thumbnail: null, image: null }, visual_files: [] },
    ]),
    "1",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media).toMatchObject({
      display: "original",
      resources: {
        originalDecodedBytes: 1073741824,
        currentOriginalOversized: true,
      },
    }),
  );
  session?.dispatch({ type: "next", source: "button" });
  expect(released).toBe(1);
  expect(session?.getSnapshot().media.resources).toMatchObject({
    originalBytes: 0,
    originalDecodedBytes: 0,
    currentOriginalOversized: false,
  });
  session?.close("button");
});

it("cancels original work at closing while retaining only the visible exit resource and rejects a late decode", async () => {
  const decoded = deferred<{
    url: string;
    width: number;
    height: number;
    release(): void;
  }>();
  const exit = deferred<void>();
  const signals: AbortSignal[] = [];
  const released: string[] = [];
  const controller = createViewerController(
    {
      acquire: () => () => {},
      thumbnail: {
        request: async (url, signal) => {
          signals.push(signal);
          return new Response(new Uint8Array([1]), {
            headers: {
              "content-type": url.includes("original")
                ? "image/original"
                : "image/thumbnail",
            },
          });
        },
        decode: async (blob) =>
          blob.type === "image/original"
            ? decoded.promise
            : {
                url: "data:thumbnail",
                width: 120,
                height: 80,
                release: () => released.push("thumbnail"),
              },
      },
    },
    { exit: () => exit.promise },
  );
  controller.open(entry(), "1");
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.display).toBe("thumbnail"),
  );
  session?.close("button");
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(session?.getSnapshot()).toMatchObject({
    status: "closing",
    media: {
      url: "data:thumbnail",
      resources: { pendingRequests: 0, pendingDecodes: 0 },
    },
  });
  decoded.resolve({
    url: "data:late",
    width: 1200,
    height: 800,
    release: () => released.push("late"),
  });
  await vi.waitFor(() => expect(released).toEqual(["late"]));
  expect(session?.getSnapshot().media.url).toBe("data:thumbnail");
  exit.resolve();
  await vi.waitFor(() => expect(session?.getSnapshot().status).toBe("closed"));
  expect(released).toEqual(["late", "thumbnail"]);
});

it("uses 30 seconds without new media bytes rather than a total download deadline and reports timeout separately", async () => {
  vi.useFakeTimers();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal | undefined;
  let requests = 0;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (_url, currentSignal) => {
        signal = currentSignal;
        requests++;
        return new Response(
          new ReadableStream({
            start: (current) => {
              stream = current;
            },
          }),
        );
      },
      decode: async () => ({
        url: "data:original",
        width: 1200,
        height: 800,
        release() {},
      }),
    },
  });
  try {
    const onlyOriginal = entry([
      { ...image, paths: { thumbnail: null, image: "/original/1" } },
    ]);
    controller.open(onlyOriginal, "1");
    const session = controller.getSession();
    for (let index = 0; index < 3; index++) {
      await vi.advanceTimersByTimeAsync(20_000);
      stream.enqueue(new Uint8Array([index]));
      await vi.advanceTimersByTimeAsync(0);
      expect(session?.getSnapshot().media.original.status).toBe("loading");
      expect(signal?.aborted).toBe(false);
    }
    stream.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(session?.getSnapshot().media).toMatchObject({
      display: "original",
      resources: { originalBytes: 3 },
    });
    session?.close("button");
    controller.open(onlyOriginal, "1");
    const stalled = controller.getSession();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signal?.aborted).toBe(true);
    expect(stalled?.getSnapshot().media.original).toMatchObject({
      status: "failed",
      download: "failed",
      failure: "timeout",
    });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(requests).toBe(2);
    stalled?.close("button");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    controller.getSession()?.close("unmount");
    vi.useRealTimers();
  }
});

it("counts real streamed thumbnail bytes even when Content-Length lies and applies the same budget on retry", async () => {
  let cancelled = 0;
  let requests = 0;
  const chunk = new Uint8Array(16 * 1024 * 1024);
  const decode = vi.fn(async () => ({
    url: "data:unexpected",
    width: 1,
    height: 1,
    release() {},
  }));
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async () => {
        requests++;
        return new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(chunk);
              stream.enqueue(chunk);
              stream.enqueue(new Uint8Array([1]));
            },
            cancel() {
              cancelled++;
            },
          }),
          { headers: { "content-length": "1" } },
        );
      },
      decode,
    },
  });
  controller.open(
    entry([{ ...image, paths: { thumbnail: "/fallback", image: null } }]),
    "1",
  );
  const session = controller.getSession();
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.thumbnail).toMatchObject({
      status: "failed",
      failure: "budget",
    }),
  );
  expect(requests).toBe(1);
  expect(cancelled).toBe(1);
  expect(decode).not.toHaveBeenCalled();
  session?.dispatch({
    type: "retry-media",
    target: "thumbnail",
    source: "button",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().media.thumbnail.status).toBe("failed"),
  );
  expect(requests).toBe(2);
  expect(cancelled).toBe(2);
  expect(session?.getSnapshot().media.resources).toMatchObject({
    thumbnailBytes: 0,
    thumbnailDecodedBytes: 0,
    pendingRequests: 0,
    pendingDecodes: 0,
  });
  session?.close("button");
});

it("discards and cancels a late original response after navigating beyond the original range", async () => {
  const old = deferred<Response>();
  let oldSignal: AbortSignal | undefined;
  let oldBodyCancelled = false;
  const controller = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url, signal) => {
        if (url === "/original/1") {
          oldSignal = signal;
          return old.promise;
        }
        return downloaded();
      },
      decode: async () => ({
        url: "data:current",
        width: 1200,
        height: 800,
        release() {},
      }),
    },
  });
  controller.open(
    entry([
      image,
      {
        ...image,
        id: "2",
        paths: { thumbnail: "/thumb/2", image: "/original/2" },
      },
      {
        ...image,
        id: "3",
        paths: { thumbnail: "/thumb/3", image: "/original/3" },
      },
      { id: "4", paths: { thumbnail: null, image: null }, visual_files: [] },
    ]),
    "1",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 3, source: "position" });
  expect(oldSignal?.aborted).toBe(true);
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      image: { id: "3" },
      media: { display: "original" },
    }),
  );
  old.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          oldBodyCancelled = true;
        },
      }),
    ),
  );
  await vi.waitFor(() => expect(oldBodyCancelled).toBe(true));
  expect(session?.getSnapshot()).toMatchObject({
    image: { id: "3" },
    media: { display: "original", url: "data:current" },
  });
  session?.close("button");
});

it("rejects the old primary file when field completion replaces it at the same original URL", async () => {
  const fields = deferred<ViewerImage | null>();
  const oldDecode = deferred<{
    url: string;
    width: number;
    height: number;
    release(): void;
  }>();
  let originals = 0;
  let oldSignal: AbortSignal | undefined;
  let oldReleased = false;
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      mediaFields: true,
      image: () => fields.promise,
      page: async () => ({ totalCount: 1, images: [] }),
    },
    thumbnail: {
      request: async (url, signal) => {
        if (url.includes("original")) {
          originals++;
          if (originals === 1) oldSignal = signal;
        }
        return new Response(new Uint8Array([1]), {
          headers: {
            "content-type":
              url.includes("original") && originals === 1
                ? "image/old"
                : "image/new",
          },
        });
      },
      decode: async (blob) =>
        blob.type === "image/old"
          ? oldDecode.promise
          : { url: "data:new", width: 1200, height: 800, release() {} },
    },
  });
  try {
    controller.open(
      entry([{ ...image, paths: { image: "/original/1" } }]),
      "1",
    );
    const session = controller.getSession();
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media.original.decode).toBe("loading"),
    );
    fields.resolve({
      ...image,
      visual_files: [
        {
          __typename: "ImageFile",
          id: "replacement",
          width: 1200,
          height: 800,
        },
      ],
    });
    await vi.waitFor(() => expect(originals).toBe(2));
    expect(oldSignal?.aborted).toBe(true);
    oldDecode.resolve({
      url: "data:old",
      width: 1200,
      height: 800,
      release() {
        oldReleased = true;
      },
    });
    await vi.waitFor(() =>
      expect(session?.getSnapshot().media).toMatchObject({
        display: "original",
        url: "data:new",
      }),
    );
    expect(originals).toBe(2);
    expect(oldSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(oldReleased).toBe(true));
    expect(session?.getSnapshot().media.url).toBe("data:new");
  } finally {
    controller.getSession()?.close("unmount");
  }
});
