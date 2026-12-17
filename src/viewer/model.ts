export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface ViewerVisualFile {
  readonly id?: string;
  readonly __typename?: "ImageFile" | "VideoFile";
  readonly path?: string;
  readonly basename?: string;
  readonly width: number;
  readonly height: number;
  readonly size?: number;
  readonly video_codec?: string;
}

export interface ViewerEntity {
  readonly id: string;
  readonly name: string;
}

export interface ViewerGallery {
  readonly id: string;
  readonly title?: string | null;
  readonly files?: readonly { readonly path: string }[];
  readonly folder?: { readonly path: string } | null;
}

export interface ViewerImage {
  readonly id: string;
  readonly title?: string | null;
  readonly paths: {
    readonly thumbnail?: string | null;
    readonly image?: string | null;
  };
  readonly code?: string | null;
  readonly date?: string | null;
  readonly photographer?: string | null;
  readonly details?: string | null;
  readonly urls?: readonly string[];
  readonly rating100?: number | null;
  readonly o_counter?: number | null;
  readonly visual_files?: readonly ViewerVisualFile[];
  readonly performers?: readonly ViewerEntity[];
  readonly galleries?: readonly ViewerGallery[];
  readonly studio?: ViewerEntity | null;
  readonly tags?: readonly ViewerEntity[];
}

export interface EntrySnapshot {
  readonly source?: {
    readonly scopeId: string;
    readonly kind:
      | "images"
      | "gallery_images"
      | "performer_images"
      | "studio_images"
      | "tag_images"
      | "gallery_add_images"
      | "galleries"
      | "performer_galleries"
      | "studio_galleries"
      | "tag_galleries"
      | "gallery_chapter"
      | "scene_gallery";
    readonly entityId?: string;
    readonly galleryId?: string;
    readonly chapterId?: string;
    readonly excludedGalleryId?: string;
  };
  readonly listId: string;
  readonly generation: number;
  readonly kind:
    | "images"
    | "gallery"
    | "performer"
    | "studio"
    | "tag"
    | "gallery_add";
  readonly variables: {
    readonly filter: {
      readonly q?: string;
      readonly page: number;
      readonly per_page: number;
      readonly sort?: string;
      readonly direction?: "ASC" | "DESC";
    };
    readonly image_filter: { readonly [key: string]: JsonValue };
  };
  readonly totalCount: number | null;
  readonly images: readonly ViewerImage[];
  readonly imageOffset?: number;
  readonly verifyPosition?: boolean;
  readonly targetPosition?: number;
  readonly intent?:
    | "image"
    | "image-preview"
    | "image-wall"
    | "scene-image"
    | "gallery-start"
    | "gallery-position"
    | "gallery-button"
    | "gallery-cover"
    | "gallery-scrubber"
    | "chapter";
}
