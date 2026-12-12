import {
  type ApolloClient,
  gql,
  type NormalizedCacheObject,
} from "@apollo/client";
import type { DocumentNode } from "graphql";
import type { ImageDataBoundary } from "../../viewer/browsing/boundary";
import type { EntrySnapshot, ViewerImage } from "../../viewer/model";

export interface HostDataApi {
  readonly GQL?: {
    readonly FindImagesDocument: DocumentNode;
    readonly FindImageDocument: DocumentNode;
  };
  readonly utils?: {
    readonly StashService: {
      getClient(): Pick<ApolloClient<NormalizedCacheObject>, "query"> &
        Partial<
          Pick<
            ApolloClient<NormalizedCacheObject>,
            "mutate" | "cache" | "refetchQueries"
          >
        >;
      useConfiguration?(): {
        readonly data?: {
          readonly configuration: {
            readonly ui?: {
              readonly ratingSystemOptions?: { readonly type?: string };
            };
          };
        };
      };
    };
  };
}

interface FindImagesData {
  readonly findImages: {
    readonly count: number;
    readonly images: readonly ViewerImage[];
  };
}

const imageDocument = gql`
  query GlideViewerImage($id: ID!) {
    findImage(id: $id) {
      id title code date photographer details urls rating100 o_counter
      paths { thumbnail preview image }
      visual_files {
        __typename
        ... on ImageFile { id basename path width height size }
        ... on VideoFile { id basename path width height size video_codec }
      }
      performers { id name }
      galleries { id title files { path } folder { path } }
      studio { id name }
      tags { id name }
    }
  }
`;

interface FindImageData {
  readonly findImage: ViewerImage | null;
}

const galleryImageDocument = gql`
  query GlideGalleryPreview($id: ID!, $index: Int!) {
    findGallery(id: $id) {
      id
      image(index: $index) {
        id title
        paths { thumbnail preview image }
        visual_files {
          __typename
          ... on ImageFile { id basename path width height size }
          ... on VideoFile { id basename path width height size video_codec }
        }
      }
    }
  }
`;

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
    async galleryImage(id, index, signal) {
      const result = await service.getClient().query<{
        findGallery: { image: ViewerImage } | null;
      }>({
        query: galleryImageDocument,
        variables: { id, index },
        fetchPolicy: "no-cache",
        errorPolicy: "none",
        context: { fetchOptions: { signal }, queryDeduplication: false },
      });
      if (signal.aborted)
        throw new Error("The gallery preview request was cancelled.");
      return result.data.findGallery?.image ?? null;
    },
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
          query: imageDocument,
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
