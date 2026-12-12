import { expect, it, vi } from "vitest";
import { createPresentationSnapshot } from "../src/ui/session-snapshot";
import { createMediaResources } from "../src/viewer/media/resources";
import { createViewerController } from "../src/viewer/session";

it("updates a background thumbnail without repainting the main image or invalidating its UI snapshot", async () => {
  let complete!: (response: Response) => void;
  const images = ["current", "neighbor"].map((id) => ({
    id,
    paths: { thumbnail: `/${id}` },
    visual_files: [{ width: 1200, height: 800 }],
  }));
  const session = createViewerController({
    acquire: () => () => {},
    thumbnail: {
      request: async (url) =>
        url === "/neighbor"
          ? new Promise<Response>((resolve) => {
              complete = resolve;
            })
          : new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 1200,
        height: 800,
        release() {},
      }),
    },
  }).open(
    {
      listId: "background",
      generation: 1,
      kind: "images",
      totalCount: 2,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images,
    },
    "current",
  ).session;
  if (!session) throw new Error("Session did not open");
  try {
    session.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 800,
      height: 600,
    });
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.url).toBe("data:ready"),
    );
    const render = vi.fn();
    session.attachImageDisplay({ render });
    render.mockClear();
    const getViewer = createPresentationSnapshot(session, "viewer");
    const getFilmstrip = createPresentationSnapshot(session, "filmstrip");
    const viewer = getViewer();
    const filmstrip = getFilmstrip();
    complete(new Response(new Uint8Array([1])));
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.resources.cachedThumbnails).toBe(2),
    );
    expect(render).not.toHaveBeenCalled();
    expect(session.getSnapshot().view).toBe(viewer.view);
    expect(session.getSnapshot().mainSwipe).toBe(viewer.mainSwipe);
    expect(getViewer()).toBe(viewer);
    expect(getFilmstrip()).not.toBe(filmstrip);
  } finally {
    session.close("unmount");
  }
});

it("coalesces background readiness into one frame while keeping resource accounting current", async () => {
  vi.useFakeTimers();
  const frames = new Map<number, () => void>();
  let serial = 0;
  const media = createMediaResources(
    {
      request: async () => new Response(new Uint8Array([1])),
      decode: async () => ({
        url: "data:ready",
        width: 10,
        height: 10,
        release() {},
      }),
    },
    undefined,
    {
      requestFrame: (callback) => {
        frames.set(++serial, callback);
        return serial;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
    },
  );
  const images = Array.from({ length: 4 }, (_, index) => ({
    id: String(index),
    paths: { thumbnail: `/thumb/${index}` },
  }));
  try {
    media.setDemand({
      current: null,
      thumbnails: images.map((image) => ({ image, distance: 1 })),
      originals: [],
      cachedImages: images,
    });
    const notify = vi.fn();
    media.subscribe(notify);
    await vi.advanceTimersByTimeAsync(0);
    expect(media.getSnapshot().resources.cachedThumbnails).toBe(4);
    expect(notify).not.toHaveBeenCalled();
    expect(frames.size).toBe(1);
    for (const callback of frames.values()) callback();
    frames.clear();
    expect(notify).toHaveBeenCalledTimes(1);
    media.dispose();
    expect(frames.size).toBe(0);
  } finally {
    media.dispose();
    vi.useRealTimers();
  }
});

it("coalesces stream progress while accounting for every byte and publishing readiness immediately", async () => {
  vi.useFakeTimers();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const media = createMediaResources({
    request: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
      ),
    decode: async () => ({
      url: "data:ready",
      width: 10,
      height: 10,
      release() {},
    }),
  });
  const image = { id: "a", paths: { thumbnail: "/thumbnail" } };
  try {
    media.setDemand({
      current: image,
      thumbnails: [{ image, distance: 0 }],
      originals: [],
      cachedImages: [image],
    });
    await vi.advanceTimersByTimeAsync(0);
    const notify = vi.fn();
    media.subscribe(notify);
    const thumbnails = media.getSnapshot().thumbnails;
    for (let index = 0; index < 40; index++) {
      stream.enqueue(new Uint8Array(10));
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(notify.mock.calls.length).toBeLessThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(media.getSnapshot().resources.thumbnailBytes).toBe(400);
    expect(media.getSnapshot().thumbnails).toBe(thumbnails);
    notify.mockClear();
    stream.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(media.getSnapshot().url).toBe("data:ready");
    expect(media.getSnapshot().thumbnail.status).toBe("ready");
    expect(notify.mock.calls.length).toBeLessThanOrEqual(2);
    notify.mockClear();
    media.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    media.dispose();
    vi.useRealTimers();
  }
});

it("preserves streamed byte views when building the media blob", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let decodedBytes: number[] = [];
  const decode = vi.fn(async (blob: Blob) => {
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) resolve(reader.result);
        else reject(new Error("Expected an array buffer"));
      };
      reader.onerror = reject;
      reader.readAsArrayBuffer(blob);
    });
    decodedBytes = [...new Uint8Array(buffer)];
    return {
      url: "data:ready",
      width: 10,
      height: 10,
      release() {},
    };
  });
  const media = createMediaResources({
    request: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
      ),
    decode,
  });
  const image = { id: "view", paths: { thumbnail: "/view" } };
  try {
    media.setDemand({
      current: image,
      thumbnails: [{ image, distance: 0 }],
      originals: [],
      cachedImages: [image],
    });
    await vi.waitFor(() => expect(stream).toBeDefined());
    stream.enqueue(new Uint8Array([99, 1, 2, 3, 88]).subarray(1, 4));
    stream.close();
    await vi.waitFor(() =>
      expect(media.getSnapshot().thumbnail.status).toBe("ready"),
    );
    expect(decodedBytes).toEqual([1, 2, 3]);
  } finally {
    media.dispose();
  }
});

it("ignores equivalent demand but accepts replacement metadata for the same image", () => {
  const media = createMediaResources();
  const image = { id: "a", paths: { thumbnail: "/a" } };
  const demand = {
    current: image,
    thumbnails: [{ image, distance: 0 }],
    originals: [],
    cachedImages: [image],
  };
  try {
    media.setDemand(demand);
    const before = media.getSnapshot();
    const notify = vi.fn();
    media.subscribe(notify);
    media.setDemand({
      ...demand,
      thumbnails: [...demand.thumbnails],
      cachedImages: [image],
    });
    expect(media.getSnapshot()).toBe(before);
    expect(notify).not.toHaveBeenCalled();
    const replacement = {
      ...image,
      paths: { thumbnail: "/replacement" },
      visual_files: [{ width: 1600, height: 900 }],
    };
    media.setDemand({
      ...demand,
      current: replacement,
      thumbnails: [{ image: replacement, distance: 0 }],
      cachedImages: [replacement],
    });
    expect(media.getSnapshot().dimensions).toEqual({
      width: 1600,
      height: 900,
    });
    expect(notify).toHaveBeenCalledTimes(1);
  } finally {
    media.dispose();
  }
});

it("defers offscreen thumbnail work during interaction and resumes it without restarting visible requests", async () => {
  const requested: string[] = [];
  const media = createMediaResources({
    request: async (url) => {
      requested.push(url);
      return new Response(new Uint8Array([1]));
    },
    decode: async () => ({
      url: "data:ready",
      width: 10,
      height: 10,
      release() {},
    }),
  });
  const images = ["a", "b", "c"].map((id) => ({
    id,
    paths: { thumbnail: `/${id}` },
  }));
  try {
    media.setFilmstripActive(true);
    media.setDemand({
      current: images[0] ?? null,
      thumbnails: images.map((image, distance) => ({ image, distance })),
      originals: [],
      cachedImages: images,
    });
    await vi.waitFor(() =>
      expect(media.getSnapshot().resources.cachedThumbnails).toBe(1),
    );
    expect(requested).toEqual(["/a"]);
    media.setVisibleMedia(["b"]);
    await vi.waitFor(() =>
      expect(media.getSnapshot().resources.cachedThumbnails).toBe(2),
    );
    expect(requested).toEqual(["/a", "/b"]);
    media.setVisibleMedia(["a"]);
    media.setFilmstripActive(false);
    await vi.waitFor(() =>
      expect(media.getSnapshot().resources.cachedThumbnails).toBe(3),
    );
    expect(requested).toEqual(["/a", "/b", "/c"]);
  } finally {
    media.dispose();
  }
});
