import type * as ReactTypes from "react";
import type { EntrySnapshot, ViewerImage } from "../../viewer/model";
import type { HostDataApi } from "./data";

export interface HostFilterModel {
  readonly currentPage: number;
  readonly itemsPerPage: number;
  readonly searchTerm?: string;
  readonly sortBy?: string;
  readonly sortDirection?: "ASC" | "DESC";
  readonly randomSeed?: number;
  makeFindFilter(): EntrySnapshot["variables"]["filter"];
  makeFilter(): EntrySnapshot["variables"]["image_filter"];
}

export interface FilteredListProps {
  readonly view?: string;
  readonly filterHook?: (filter: HostFilterModel) => HostFilterModel;
}

export interface ImageListProps {
  readonly filter: HostFilterModel;
  readonly images: readonly ViewerImage[];
  readonly totalCount: number;
}

export interface ImageCardProps {
  readonly image: ViewerImage;
  readonly onPreview?: ReactTypes.MouseEventHandler;
}

export type HostNext = (
  props: unknown,
  second?: unknown,
) => ReactTypes.ReactNode;
export type HostPatch = (
  props: unknown,
  second: unknown,
  third?: HostNext,
) => ReactTypes.ReactNode;

export interface StashPluginApi extends HostDataApi {
  readonly React: typeof ReactTypes;
  readonly ReactDOM: Pick<typeof import("react-dom"), "createPortal">;
  readonly libraries: {
    readonly Intl: { useIntl(): { readonly locale: string } };
    readonly ReactRouterDOM?: {
      useHistory(): {
        push(path: string): void;
        createHref(location: { pathname: string }): string;
      };
    };
  };
  readonly hooks: {
    useToast(): {
      toast(message: {
        readonly content: string;
        readonly variant: "warning" | "danger";
        readonly priority?: number;
        readonly delay?: number;
      }): void;
    };
  };
  readonly components?: Record<string, unknown>;
  readonly loadableComponents?: Partial<
    Record<
      "Galleries" | "GalleryViewer",
      () => Promise<{
        default: ReactTypes.FunctionComponent<Record<string, unknown>>;
      }>
    >
  >;
  readonly Event: EventTarget;
  readonly patch: { instead(name: string, callback: HostPatch): void };
}
