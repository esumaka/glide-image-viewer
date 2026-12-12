import {
  ApolloClient,
  ApolloLink,
  gql,
  InMemoryCache,
  Observable,
} from "@apollo/client";
import { expect, it, vi } from "vitest";
import { createHostDataBoundary } from "../src/host/stash/data";
import { createViewerController } from "../src/viewer/session";

it("reads through the host client without cache side effects before accepting a valid response", async () => {
  const results: Array<(count: number) => void> = [];
  const signals: AbortSignal[] = [];
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          signals.push(operation.getContext().fetchOptions.signal);
          results.push((count) => {
            observer.next({
              data: {
                findImages: {
                  __typename: "FindImagesResultType",
                  count,
                  images: [
                    {
                      __typename: "Image",
                      id: "51",
                      title: "Network image",
                      paths: { __typename: "ImagePathsType", thumbnail: null },
                    },
                  ],
                },
              },
            });
            observer.complete();
          });
        }),
    ),
  });
  const documents = {
    FindImagesDocument: gql`query FindImages($filter: FindFilterType, $image_filter: ImageFilterType) { findImages(filter: $filter, image_filter: $image_filter) { count images { id title paths { thumbnail } } } }`,
    FindImageDocument: gql`query FindImage($id: ID!) { findImage(id: $id) { id title paths { thumbnail } } }`,
  };
  const controller = createViewerController({
    acquire: () => () => {},
    data: createHostDataBoundary({
      GQL: documents,
      utils: { StashService: { getClient: () => client } },
    }),
  });
  controller.open(
    {
      listId: "host-data",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 1 }, image_filter: {} },
      totalCount: 100,
      images: [
        { id: "1", paths: { thumbnail: null, image: null }, visual_files: [] },
      ],
    },
    "1",
  );
  const session = controller.getSession();
  session?.dispatch({ type: "jump", position: 51, source: "position" });
  await vi.waitFor(() => expect(results).toHaveLength(1));
  session?.close("button");
  expect(signals[0]?.aborted).toBe(true);
  results[0]?.(0);
  await Promise.resolve();
  await Promise.resolve();
  expect(client.extract()).toEqual({});
  expect(controller.getSession()).toBeNull();
  client.stop();
});
