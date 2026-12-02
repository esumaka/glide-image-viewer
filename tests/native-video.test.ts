import { expect, it, vi } from "vitest";
import { createBrowserVideoBoundary } from "../src/host/video";
import { createViewerController } from "../src/viewer-session";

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
