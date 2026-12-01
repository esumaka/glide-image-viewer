import { gql, NetworkStatus } from "@apollo/client";
import type { MetadataWriteBoundary, RatingFields } from "../metadata-writes";
import type { HostDataApi } from "./data";

const ratingMutation = gql`
  mutation GlideViewerRateImage($input: ImageUpdateInput!) {
    imageUpdate(input: $input) { __typename id rating100 }
  }
`;
const ratingQuery = gql`
  query GlideViewerRating($id: ID!) {
    findImage(id: $id) { __typename id rating100 }
  }
`;
const ratingFragment = gql`
  fragment GlideViewerRatingFields on Image { id rating100 }
`;

export function createHostMetadataBoundary(
  api: HostDataApi,
  failure: MetadataWriteBoundary["failure"],
): MetadataWriteBoundary | undefined {
  const client = api.utils?.StashService.getClient();
  const mutate = client?.mutate?.bind(client);
  const cache = client?.cache;
  const refetchQueries = client?.refetchQueries?.bind(client);
  if (!client || !mutate || !cache || !refetchQueries) return undefined;
  const release =
    "release" in cache && typeof cache.release === "function"
      ? cache.release.bind(cache)
      : undefined;
  if (!release) return undefined;
  return {
    async rate(id, rating100, signal) {
      const result = await mutate<
        { imageUpdate: RatingFields | null },
        { input: RatingFields }
      >({
        mutation: ratingMutation,
        variables: { input: { id, rating100 } },
        fetchPolicy: "no-cache",
        errorPolicy: "none",
        context: { fetchOptions: { signal } },
      });
      if (signal.aborted || !result.data?.imageUpdate)
        throw new Error("The rating could not be saved.");
      return result.data.imageUpdate;
    },
    async rating(id, signal) {
      const result = await client.query<
        { findImage: RatingFields | null },
        { id: string }
      >({
        query: ratingQuery,
        variables: { id },
        fetchPolicy: "no-cache",
        errorPolicy: "none",
        context: { fetchOptions: { signal }, queryDeduplication: false },
      });
      if (signal.aborted || !result.data?.findImage)
        throw new Error("The saved rating could not be read.");
      return result.data.findImage;
    },
    synchronize(fields, invalidate) {
      const id = cache.identify({ __typename: "Image", id: fields.id });
      if (!id) return;
      cache.writeFragment({
        id,
        fragment: ratingFragment,
        data: {
          __typename: "Image",
          id: fields.id,
          rating100: fields.rating100,
        },
      });
      release(id);
      if (invalidate)
        void refetchQueries({
          include: "active",
          updateCache(cache) {
            cache.evict({ id: "ROOT_QUERY", fieldName: "findImages" });
          },
          onQueryUpdated(query) {
            const images = query.query.definitions.some(
              (definition) =>
                definition.kind === "OperationDefinition" &&
                definition.selectionSet.selections.some(
                  (selection) =>
                    selection.kind === "Field" &&
                    selection.name.value === "findImages",
                ),
            );
            if (!images || query.options.fetchPolicy === "cache-only")
              return false;
            return query.reobserve(
              {
                fetchPolicy: "network-only",
                context: {
                  ...query.options.context,
                  queryDeduplication: false,
                },
              },
              NetworkStatus.refetch,
            );
          },
        }).catch(() => {
          // Host lists retain their own query errors; the rating was saved.
        });
    },
    failure,
  };
}
