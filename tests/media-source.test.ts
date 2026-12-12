import { expect, it, vi } from "vitest";
import { createMediaResources } from "../src/viewer/media/resources";
import type { ViewerImage } from "../src/viewer/session";

it.each([
  ["private, max-age=31536000, immutable", true],
  ["public, max-age=300", false],
  ["private, max-age=300, immutable, no-store", false],
  ["private, max-age=300, immutable, no-cache", false],
  ["max-age=0, immutable", false],
  ["", false],
])("only reuses a fresh immutable response for decoding: %s", async (cacheControl, reusable) => {
  const url = "http://localhost/image/1/image";
  const response = new Response(new Uint8Array([1, 2, 3]), {
    headers: { "cache-control": cacheControl, "content-type": "image/jpeg" },
  });
  Object.defineProperty(response, "url", { value: url });
  const decode = vi.fn(
    async (_blob: Blob, _signal: AbortSignal, _sourceUrl?: string) => ({
      url: "data:ready",
      width: 3840,
      height: 2160,
      release() {},
    }),
  );
  const media = createMediaResources({ request: async () => response, decode });
  const image: ViewerImage = {
    id: "1",
    paths: { image: url },
    visual_files: [{ __typename: "ImageFile", width: 3840, height: 2160 }],
  };
  try {
    media.setDemand({
      current: image,
      thumbnails: [],
      originals: [{ image, distance: 0 }],
      cachedImages: [image],
    });
    await vi.waitFor(() =>
      expect(media.getSnapshot().display).toBe("original"),
    );
    expect(decode.mock.calls[0]?.[2]).toBe(reusable ? url : undefined);
  } finally {
    media.dispose();
  }
});

it("immediately selects a ready preview while originals prepare, then supplies the preview beneath the deferred original", async () => {
  const images: ViewerImage[] = ["a", "b", "c"].map((id) => ({
    id,
    paths: { image: `/original/${id}`, thumbnail: `/thumbnail/${id}` },
    visual_files: [{ __typename: "ImageFile", width: 3840, height: 2160 }],
  }));
  const pending: Array<() => void> = [];
  const releases = vi.fn();
  const media = createMediaResources({
    request: async (url) => {
      const response = new Response(new Uint8Array([1]), {
        headers: { "cache-control": "max-age=31536000, immutable" },
      });
      Object.defineProperty(response, "url", { value: url });
      return response;
    },
    decode: async (_blob, _signal, url) => ({
      url: url ?? "",
      width: 320,
      height: 180,
      release: releases,
    }),
    prepareOriginal: async (_blob, _signal, url) => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return {
        url: url ?? "",
        width: 3840,
        height: 2160,
        decoding: "deferred",
        release: releases,
      };
    },
  });
  const select = (index: number) =>
    media.setDemand({
      current: images[index] ?? null,
      thumbnails: images.map((image) => ({ image, distance: 0 })),
      originals: images.map((image) => ({ image, distance: 0 })),
      cachedImages: images,
    });
  try {
    select(0);
    await vi.waitFor(() =>
      expect(media.getSnapshot().resources.cachedThumbnails).toBe(3),
    );
    select(1);
    expect(media.getSnapshot()).toMatchObject({
      display: "thumbnail",
      url: "/thumbnail/b",
      fallbackUrl: undefined,
    });
    pending.shift()?.();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()?.();
    await vi.waitFor(() =>
      expect(media.getSnapshot()).toMatchObject({
        display: "original",
        url: "/original/b",
        fallbackUrl: "/thumbnail/b",
        original: { decode: "deferred" },
      }),
    );
    select(2);
    expect(media.getSnapshot()).toMatchObject({
      display: "thumbnail",
      url: "/thumbnail/c",
    });
    select(1);
    expect(media.getSnapshot()).toMatchObject({
      display: "original",
      url: "/original/b",
      fallbackUrl: "/thumbnail/b",
    });
    media.dispose();
    const before = releases.mock.calls.length;
    pending.shift()?.();
    await vi.waitFor(() =>
      expect(releases.mock.calls.length).toBeGreaterThan(before),
    );
  } finally {
    media.dispose();
  }
});
