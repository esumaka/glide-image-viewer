import {
  ApolloClient,
  ApolloLink,
  gql,
  InMemoryCache,
  Observable,
} from "@apollo/client";
import { expect, it, vi } from "vitest";
import { createHostMetadataBoundary } from "../src/host/writes";
import { createViewerController } from "../src/viewer-session";

it("arbitrates raw host mutations before changing shared cards and synchronizes only the accepted image rating", async () => {
  const fragment = gql`fragment CardRating on Image { id title rating100 o_counter }`;
  const cache = new InMemoryCache();
  for (const id of ["a", "b"])
    cache.writeFragment({
      id: `Image:${id}`,
      fragment,
      data: {
        __typename: "Image",
        id,
        title: `Host ${id}`,
        rating100: 50,
        o_counter: 7,
      },
    });
  let wrongId = true;
  const signals: AbortSignal[] = [];
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      (operation) =>
        new Observable((observer) => {
          signals.push(operation.getContext().fetchOptions.signal);
          const mutation = operation.operationName === "GlideViewerRateImage";
          observer.next({
            data: mutation
              ? {
                  imageUpdate: {
                    __typename: "Image",
                    id: wrongId ? "b" : "a",
                    rating100: 96,
                  },
                }
              : { findImage: { __typename: "Image", id: "a", rating100: 60 } },
          });
          observer.complete();
        }),
    ),
  });
  const failures: boolean[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      (_image, recovered) => failures.push(recovered),
    ),
  });
  controller.open(
    {
      listId: "cache",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 1 }, image_filter: {} },
      totalCount: 1,
      images: [{ id: "a", rating100: 50, paths: { thumbnail: null } }],
    },
    "a",
  );
  const session = controller.getSession();
  session?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().ratingWrite.status).toBe("failed"),
  );
  expect(cache.readFragment({ id: "Image:b", fragment })).toMatchObject({
    title: "Host b",
    rating100: 50,
    o_counter: 7,
  });
  expect(cache.readFragment({ id: "Image:a", fragment })).toMatchObject({
    title: "Host a",
    rating100: 60,
    o_counter: 7,
  });
  expect(failures).toEqual([true]);
  wrongId = false;
  session?.dispatch({
    type: "set-rating",
    value: "4.8",
    system: "stars",
    source: "rating",
  });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().image?.rating100).toBe(96),
  );
  expect(cache.readFragment({ id: "Image:a", fragment })).toMatchObject({
    title: "Host a",
    rating100: 96,
    o_counter: 7,
  });
  expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  session?.close("unmount");
  client.stop();
});

it("lets the host reclaim a rating entity with no remaining card references after a cache reset", async () => {
  const cache = new InMemoryCache();
  const client = new ApolloClient({
    cache,
    link: new ApolloLink(
      () =>
        new Observable((observer) => {
          observer.next({
            data: {
              imageUpdate: { __typename: "Image", id: "a", rating100: 96 },
            },
          });
          observer.complete();
        }),
    ),
  });
  const controller = createViewerController({
    acquire: () => () => {},
    metadata: createHostMetadataBoundary(
      { utils: { StashService: { getClient: () => client } } },
      () => {},
    ),
  });
  controller.open(
    {
      listId: "reset-cache",
      generation: 1,
      kind: "images",
      variables: { filter: { page: 1, per_page: 1 }, image_filter: {} },
      totalCount: 1,
      images: [{ id: "a", rating100: 85, paths: { thumbnail: null } }],
    },
    "a",
  );
  controller
    .getSession()
    ?.dispatch({
      type: "set-rating",
      value: "4.8",
      system: "stars",
      source: "rating",
    });
  await vi.waitFor(() =>
    expect(controller.getSession()?.getSnapshot().image?.rating100).toBe(96),
  );
  expect(cache.extract()["Image:a"]).toMatchObject({ rating100: 96 });
  controller.getSession()?.close("unmount");
  cache.gc();
  expect(cache.extract()["Image:a"]).toBeUndefined();
  client.stop();
});
