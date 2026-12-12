import { ApolloClient, ApolloLink, gql, InMemoryCache } from "@apollo/client";
import { expect, it, vi } from "vitest";
import { createHostMetadataBoundary } from "../src/host/stash/writes";
import { createViewerController } from "../src/viewer/session";

it("synchronizes a page atomically without exposing partially updated metadata to host cards", async () => {
  const query = gql`query Cards { findImages { images { id rating100 o_counter } } }`;
  const cache = new InMemoryCache();
  const images = Array.from({ length: 50 }, (_, i) => ({
    __typename: "Image",
    id: String(i + 1),
    rating100: 80,
    o_counter: 3,
    paths: { thumbnail: null },
  }));
  cache.writeQuery({
    query,
    data: {
      findImages: {
        images: images.map((image) => ({
          ...image,
          rating100: 0,
          o_counter: 0,
        })),
      },
    },
  });
  const notify = vi.fn();
  const unwatch = cache.watch({ query, optimistic: false, callback: notify });
  const write = vi.spyOn(cache, "writeFragment");
  const client = new ApolloClient({ cache, link: ApolloLink.empty() });
  const boundary = createHostMetadataBoundary(
    { utils: { StashService: { getClient: () => client } } },
    () => {},
  );
  const session = createViewerController({
    acquire: () => () => {},
    metadata: boundary,
    data: {
      page: async () => ({ totalCount: 50, images }),
      image: async () => null,
    },
  }).open(
    {
      listId: "page-cache",
      generation: 1,
      kind: "images",
      totalCount: 50,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: images.slice(0, 1),
    },
    "1",
  ).session;
  if (!session) throw new Error("Session did not open");
  try {
    session.dispatch({ type: "jump", position: 25, source: "position" });
    await vi.waitFor(() =>
      expect(session.getSnapshot().resources.cachedRecords).toBe(50),
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(50);
    expect(cache.readQuery({ query })).toEqual({
      findImages: {
        images: images.map(({ paths: _paths, ...image }) => image),
      },
    });
    write.mockClear();
    notify.mockClear();
    boundary?.synchronizeMany?.(images);
    expect(write).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    boundary?.synchronizeMany?.([{ id: "1", rating100: null }]);
    expect(
      cache.readFragment({
        id: "Image:1",
        fragment: gql`fragment PartialMetadata on Image { rating100 o_counter }`,
      }),
    ).toMatchObject({ rating100: null, o_counter: 3 });
  } finally {
    session.close("unmount");
    unwatch();
    client.stop();
  }
});
