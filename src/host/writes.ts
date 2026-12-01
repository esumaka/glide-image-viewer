import { gql, NetworkStatus } from "@apollo/client";
import type {
  MetadataWriteBoundary,
  OCountFields,
  RatingFields,
} from "../metadata-writes";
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

const incrementMutation = gql`mutation GlideViewerIncrementO($id: ID!) { imageIncrementO(id: $id) }`;
const decrementMutation = gql`mutation GlideViewerDecrementO($id: ID!) { imageDecrementO(id: $id) }`;
const resetMutation = gql`mutation GlideViewerResetO($id: ID!) { imageResetO(id: $id) }`;
const countQuery = gql`query GlideViewerOCount($id: ID!) { findImage(id: $id) { id o_counter } }`;
const countFragment = gql`fragment GlideViewerOCountFields on Image { id o_counter }`;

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
  const refreshQueries = refetchQueries;
  function refresh(count: boolean) {
    const roots = count
      ? [
          "findImages",
          "findPerformers",
          "findPerformer",
          "findStudios",
          "findStudio",
          "stats",
        ]
      : ["findImages"];
    void refreshQueries({
      include: "active",
      updateCache(cache) {
        for (const fieldName of roots)
          cache.evict({ id: "ROOT_QUERY", fieldName });
        if (count) {
          for (const [id, entity] of Object.entries(cache.extract())) {
            if (
              entity?.__typename === "Performer" ||
              entity?.__typename === "Studio"
            )
              cache.evict({ id, fieldName: "o_counter" });
          }
        }
      },
      onQueryUpdated(query) {
        const affected = query.query.definitions.some(
          (definition) =>
            definition.kind === "OperationDefinition" &&
            definition.selectionSet.selections.some(
              (selection) =>
                selection.kind === "Field" &&
                roots.includes(selection.name.value),
            ),
        );
        if (!affected || query.options.fetchPolicy === "cache-only")
          return false;
        return query.reobserve(
          {
            fetchPolicy: "network-only",
            context: { ...query.options.context, queryDeduplication: false },
          },
          NetworkStatus.refetch,
        );
      },
    }).catch(() => {
      // Host queries retain their own errors; the metadata was already saved.
    });
  }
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
      if (invalidate) refresh(false);
    },
    oCount: {
      async write(id, operation, signal) {
        const mutations = {
          increment: incrementMutation,
          decrement: decrementMutation,
          reset: resetMutation,
        };
        const names = {
          increment: "imageIncrementO",
          decrement: "imageDecrementO",
          reset: "imageResetO",
        } as const;
        const result = await mutate<Record<string, number>, { id: string }>({
          mutation: mutations[operation],
          variables: { id },
          fetchPolicy: "no-cache",
          errorPolicy: "none",
          context: { fetchOptions: { signal } },
        });
        const value = result.data?.[names[operation]];
        if (
          signal.aborted ||
          typeof value !== "number" ||
          !Number.isInteger(value) ||
          value < 0
        )
          throw new Error("The O Count could not be saved.");
        return { id, o_counter: value };
      },
      async read(id, signal) {
        const result = await client.query<
          { findImage: OCountFields | null },
          { id: string }
        >({
          query: countQuery,
          variables: { id },
          fetchPolicy: "no-cache",
          errorPolicy: "none",
          context: { fetchOptions: { signal }, queryDeduplication: false },
        });
        if (signal.aborted || !result.data?.findImage)
          throw new Error("The saved O Count could not be read.");
        return result.data.findImage;
      },
      synchronize(fields, invalidate) {
        const id = cache.identify({ __typename: "Image", id: fields.id });
        if (!id) return;
        cache.writeFragment({
          id,
          fragment: countFragment,
          data: { __typename: "Image", ...fields },
        });
        release(id);
        if (invalidate) refresh(true);
      },
    },
    failure,
  };
}
