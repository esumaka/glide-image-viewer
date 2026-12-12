import type { ViewerImage, ViewerVisualFile } from "./viewer-session";

export type PrimaryFileKind = "unknown" | "no-file" | "image" | "gif" | "video";

type Dimensions = Pick<ViewerVisualFile, "width" | "height">;

export function positiveDimensions(size: Dimensions | null | undefined) {
  return size && size.width > 0 && size.height > 0 ? size : null;
}

export function primaryFile(image: ViewerImage | null) {
  const files = image?.visual_files;
  const file = files?.[0];
  let kind: PrimaryFileKind;
  if (!file) kind = files?.length === 0 ? "no-file" : "unknown";
  else if (file.__typename !== "VideoFile") kind = "image";
  else kind = file.video_codec === "gif" ? "gif" : "video";

  const supportsImageOperations = kind === "image" || kind === "gif";
  return {
    file,
    kind,
    dimensions: positiveDimensions(file),
    supportsImageOperations,
    // A thumbnail can arrive before the file list.
    thumbnailUrl: kind === "no-file" ? null : (image?.paths.thumbnail ?? null),
    originalUrl: supportsImageOperations ? (image?.paths.image ?? null) : null,
  };
}

export function primaryFileName(file: ViewerVisualFile | undefined) {
  return file?.basename || file?.path?.split(/[\\/]/).at(-1) || "";
}

export function primaryFileDownload(image: ViewerImage | null) {
  const { file } = primaryFile(image);
  const url = image?.paths.image;
  return file && url ? { url, filename: primaryFileName(file) } : null;
}
