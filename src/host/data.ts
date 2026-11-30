import type { ApolloClient, NormalizedCacheObject } from "@apollo/client";
import type { DocumentNode } from "graphql";
import type {
  EntrySnapshot,
  ImageDataBoundary,
  ViewerImage,
} from "../viewer-session";

export interface HostDataApi {
  readonly GQL?: {
    readonly FindImagesDocument: DocumentNode;
    readonly FindImageDocument: DocumentNode;
  };
  readonly utils?: {
    readonly StashService: {
      getClient(): Pick<ApolloClient<NormalizedCacheObject>, "query">;
    };
  };
}

interface FindImagesData {
  readonly findImages: {
    readonly count: number;
    readonly images: readonly ViewerImage[];
  };
}

interface FindImageData {
  readonly findImage: ViewerImage | null;
}

export function createHostDataBoundary(
  api: HostDataApi,
): ImageDataBoundary | undefined {
  const documents = api.GQL;
  const service = api.utils?.StashService;
  if (
    !documents?.FindImagesDocument ||
    !documents.FindImageDocument ||
    typeof service?.getClient !== "function"
  )
    return undefined;
  return {
    mediaFields: true,
    async page(variables, signal) {
      const result = await service
        .getClient()
        .query<FindImagesData, EntrySnapshot["variables"]>({
          query: documents.FindImagesDocument,
          variables,
          fetchPolicy: "no-cache",
          errorPolicy: "none",
          context: { fetchOptions: { signal }, queryDeduplication: false },
        });
      if (signal.aborted)
        throw new Error("The image page request was cancelled.");
      return {
        totalCount: result.data.findImages.count,
        images: result.data.findImages.images,
      };
    },
    async image(id, signal) {
      const result = await service
        .getClient()
        .query<FindImageData, { readonly id: string }>({
          query: documents.FindImageDocument,
          variables: { id },
          fetchPolicy: "no-cache",
          errorPolicy: "none",
          context: { fetchOptions: { signal }, queryDeduplication: false },
        });
      if (signal.aborted)
        throw new Error("The image field request was cancelled.");
      return result.data.findImage;
    },
  };
}
