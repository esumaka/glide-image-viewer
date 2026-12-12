import { expect, it } from "vitest";
import {
  primaryFile,
  primaryFileDownload,
  primaryFileName,
} from "../src/viewer/media/primary-file";

const record = {
  id: "1",
  paths: { thumbnail: "/thumb", image: "/original" },
};
const photo = {
  id: "photo",
  __typename: "ImageFile",
  width: 600,
  height: 400,
  size: 0,
  basename: "photo.jpg",
  path: "/media/other.jpg",
} as const;
const video = {
  id: "video",
  __typename: "VideoFile",
  width: 1920,
  height: 1080,
  video_codec: "h264",
  path: "C:\\media\\clip.mp4",
} as const;

it("allows a thumbnail while waiting for the file list, then suppresses it for an empty list", () => {
  const empty = { ...record, visual_files: [] };
  expect(primaryFile(null).kind).toBe("unknown");
  expect(primaryFile(record)).toMatchObject({
    kind: "unknown",
    thumbnailUrl: "/thumb",
    originalUrl: null,
    dimensions: null,
    supportsImageOperations: false,
  });
  expect(primaryFile(empty)).toMatchObject({
    kind: "no-file",
    thumbnailUrl: null,
    originalUrl: null,
    dimensions: null,
    supportsImageOperations: false,
  });
  expect(primaryFileDownload(record)).toBeNull();
  expect(primaryFileDownload(empty)).toBeNull();
});

it("uses the first file for classification, dimensions, metadata and downloads", () => {
  const image = { ...record, visual_files: [photo, video] };
  const primary = primaryFile(image);
  expect(primary.file).toBe(photo);
  expect(primary).toMatchObject({
    kind: "image",
    dimensions: { width: 600, height: 400 },
    supportsImageOperations: true,
    originalUrl: "/original",
  });
  expect(primaryFileDownload(image)).toEqual({
    url: "/original",
    filename: "photo.jpg",
  });
});

it("allows a video download without requesting the video as an image original", () => {
  const image = { ...record, visual_files: [video, photo] };
  expect(primaryFile(image)).toMatchObject({
    kind: "video",
    supportsImageOperations: false,
    thumbnailUrl: "/thumb",
    originalUrl: null,
  });
  expect(primaryFileDownload(image)).toEqual({
    url: "/original",
    filename: "clip.mp4",
  });
});

it("treats a GIF reported as a video as an image for loading and operations", () => {
  const gif = { ...video, video_codec: "gif", path: "/media/animation.gif" };
  const primary = primaryFile({ ...record, visual_files: [gif] });
  expect(primary).toMatchObject({
    kind: "gif",
    supportsImageOperations: true,
    originalUrl: "/original",
  });
  expect(primaryFileName(primary.file)).toBe("animation.gif");
});

it.each([
  [0, 200],
  [100, -1],
])("keeps image capabilities with missing dimensions (%i x %i)", (width, height) => {
  const image = { ...record, visual_files: [{ width, height }, photo] };
  expect(primaryFile(image)).toMatchObject({
    kind: "image",
    dimensions: null,
    supportsImageOperations: true,
    originalUrl: "/original",
  });
  expect(primaryFileDownload(image)).toEqual({
    url: "/original",
    filename: "",
  });
});

it("never substitutes a thumbnail for a missing download URL", () => {
  const image = {
    ...record,
    paths: { thumbnail: "/thumb" },
    visual_files: [photo],
  };
  expect(primaryFileDownload(image)).toBeNull();
});
