import type { EntrySnapshot, ViewerImage } from "../model";

export interface ImageDataBoundary {
  readonly mediaFields?: boolean;
  galleryImage?(
    galleryId: string,
    index: number,
    signal: AbortSignal,
  ): Promise<ViewerImage | null>;
  page(
    variables: EntrySnapshot["variables"],
    signal: AbortSignal,
  ): Promise<{
    readonly totalCount: number;
    readonly images: readonly ViewerImage[];
  }>;
  image(id: string, signal: AbortSignal): Promise<ViewerImage | null>;
}
