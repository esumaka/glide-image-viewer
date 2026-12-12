import { expect, it, vi } from "vitest";
import { createBrowserThumbnailBoundary } from "../src/host/browser/thumbnail";

function imageHarness() {
  const node = document.createElement("img");
  let finishDecode!: () => void;
  const decode = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishDecode = resolve;
      }),
  );
  Object.defineProperties(node, {
    naturalWidth: { value: 3840 },
    naturalHeight: { value: 2160 },
    decode: { value: decode },
  });
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag) =>
    tag === "img" ? node : create(tag),
  );
  return { node, decode, finish: () => finishDecode() };
}

it("prepares immutable JPEG originals without forcing full-resolution decode and upload", async () => {
  const { node, decode } = imageHarness();
  const reader = vi.spyOn(FileReader.prototype, "readAsDataURL");
  const boundary = createBrowserThumbnailBoundary(document);
  const source = new URL("/image/1/image", document.baseURI).href;
  const prepared = boundary.prepareOriginal?.(
    new Blob(["jpeg"], { type: "image/jpeg" }),
    new AbortController().signal,
    source,
  );
  expect(node.src).toBe(source);
  expect(node.decoding).toBe("async");
  node.dispatchEvent(new Event("load"));
  const result = await prepared;
  expect(result).toMatchObject({
    url: source,
    width: 3840,
    height: 2160,
    decoding: "deferred",
  });
  expect(decode).not.toHaveBeenCalled();
  expect(reader).not.toHaveBeenCalled();
  result?.release();
  const released = node.src;
  result?.release();
  expect(node.src).toBe(released);
  expect(node.src).not.toBe(source);
});

it.each([
  "image/png",
  "image/gif",
  "image/webp",
])("retains explicit readiness for potentially transparent or animated %s originals", async (type) => {
  const { node, decode, finish } = imageHarness();
  const boundary = createBrowserThumbnailBoundary(document);
  let ready = false;
  const prepared = boundary
    .prepareOriginal?.(
      new Blob(["image"], { type }),
      new AbortController().signal,
      new URL("/image/1/image", document.baseURI).href,
    )
    .then((value) => {
      ready = true;
      return value;
    });
  node.dispatchEvent(new Event("load"));
  await Promise.resolve();
  expect(decode).toHaveBeenCalledOnce();
  expect(ready).toBe(false);
  finish();
  const result = await prepared;
  expect(result?.decoding).toBeUndefined();
  result?.release();
});

it("still decodes JPEG thumbnails before announcing that their preview is ready", async () => {
  const { node, decode, finish } = imageHarness();
  const prepared = createBrowserThumbnailBoundary(document).decode(
    new Blob(["jpeg"], { type: "image/jpeg" }),
    new AbortController().signal,
    new URL("/thumbnail", document.baseURI).href,
  );
  node.dispatchEvent(new Event("load"));
  expect(decode).toHaveBeenCalledOnce();
  finish();
  (await prepared).release();
});

it("aborts a pending original and ignores its late load event", async () => {
  const { node, decode } = imageHarness();
  const abort = new AbortController();
  const prepared = createBrowserThumbnailBoundary(document).prepareOriginal?.(
    new Blob(["jpeg"], { type: "image/jpeg" }),
    abort.signal,
    new URL("/original", document.baseURI).href,
  );
  abort.abort();
  await expect(prepared).rejects.toMatchObject({ name: "AbortError" });
  node.dispatchEvent(new Event("load"));
  expect(decode).not.toHaveBeenCalled();
  expect(node.onload).toBeNull();
});
