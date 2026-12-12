import { expect, it, vi } from "vitest";
import { createBrowserVideoBoundary } from "../src/host/browser/video";
import { createViewerController } from "../src/viewer/session";

it("uses one native controls element with the original source and clears its source on close", async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const load = vi
    .spyOn(HTMLMediaElement.prototype, "load")
    .mockImplementation(() => {});
  const session = createViewerController({
    acquire: () => () => {},
    video: createBrowserVideoBoundary(document),
  }).open(
    {
      listId: "native",
      generation: 1,
      kind: "images",
      totalCount: 1,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        {
          id: "video",
          paths: { image: "/original.mp4" },
          visual_files: [
            {
              __typename: "VideoFile",
              width: 640,
              height: 360,
              video_codec: "h264",
            },
          ],
        },
      ],
    },
    "video",
  ).session;
  if (!session) throw new Error("Viewer session did not open");
  const target = document.createElement("div");
  session.attachVideoDisplay(target);
  expect(target.querySelector("video")).toBeNull();
  session.dispatch({ type: "play-video", source: "button" });
  const native = target.querySelector("video");
  expect(native?.getAttribute("src")).toBe("/original.mp4");
  expect(native?.controls).toBe(true);
  expect(native?.playsInline).toBe(true);
  expect(native?.loop).toBe(false);
  expect(play).toHaveBeenCalledTimes(1);
  native?.dispatchEvent(new Event("pause"));
  expect(target.querySelectorAll("video")).toHaveLength(1);
  expect(session.getSnapshot().media.video.status).toBe("paused");
  session.close("unmount");
  expect(native?.hasAttribute("src")).toBe(false);
  expect(target.querySelector("video")).toBeNull();
  expect(pause).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
});

it.each([
  { source: "event", headRejected: false },
  { source: "play-rejection", headRejected: false },
  { source: "event", headRejected: true },
  { source: "play-rejection", headRejected: true },
])("keeps transport failures retryable and recognizes unsupported codecs ($source, HEAD rejected: $headRejected)", async ({
  source,
  headRejected,
}) => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() =>
    source === "play-rejection"
      ? Promise.reject(
          new DOMException("The source is unavailable", "NotSupportedError"),
        )
      : Promise.resolve(),
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const cancel = vi.fn();
  const readableSource = new Response(new ReadableStream({ cancel }), {
    status: headRejected ? 206 : 200,
  });
  const request = vi.spyOn(globalThis, "fetch");
  if (headRejected) {
    request
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockResolvedValueOnce(readableSource);
  } else {
    request
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(readableSource);
  }
  const session = createViewerController({
    acquire: () => () => {},
    video: createBrowserVideoBoundary(document),
  }).open(
    {
      listId: "source-failure",
      generation: 1,
      kind: "images",
      totalCount: 1,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        {
          id: "video",
          paths: { image: "/original.mp4" },
          visual_files: [
            {
              __typename: "VideoFile",
              video_codec: "h264",
              width: 640,
              height: 360,
            },
          ],
        },
      ],
    },
    "video",
  ).session;
  if (!session) throw new Error("Viewer session did not open");
  const target = document.createElement("div");
  session.attachVideoDisplay(target);
  const fail = () => {
    session.dispatch({ type: "play-video", source: "button" });
    if (source === "event") {
      const player = target.querySelector("video");
      if (!player) throw new Error("Native player did not mount");
      Object.defineProperty(player, "error", { value: { code: 4 } });
      player.dispatchEvent(new Event("error"));
    }
  };
  try {
    fail();
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.video.status).toBe("failed"),
    );
    expect(request.mock.calls[0]?.[1]?.method).toBe("HEAD");
    fail();
    await vi.waitFor(() =>
      expect(session.getSnapshot().media.video.status).toBe("unsupported"),
    );
    expect(target.querySelector("video")).toBeNull();
    if (headRejected) {
      expect(request).toHaveBeenCalledTimes(4);
      expect(request.mock.calls[1]?.[1]).toMatchObject({
        headers: { Range: "bytes=0-0" },
      });
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  } finally {
    session.close("unmount");
  }
});
