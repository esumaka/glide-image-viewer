import { expect, it, vi } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
  type ViewerImage,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "metadata",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 2 }, image_filter: {} },
  totalCount: 2,
  images: [
    { id: "a", paths: { thumbnail: null } },
    { id: "b", paths: { thumbnail: null } },
  ],
};
const details = (id: string): ViewerImage => ({
  id,
  paths: { thumbnail: null },
  title: "Original title",
  code: null,
  date: null,
  photographer: null,
  details: "Original description",
  urls: [],
  rating100: null,
  o_counter: 0,
  visual_files: [],
  performers: [],
  galleries: [],
  studio: null,
  tags: [],
});

it("opens information through the session and supplements only the selected image within the shared request budget", async () => {
  const reads: {
    id: string;
    signal: AbortSignal;
    resolve(value: ViewerImage): void;
  }[] = [];
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 2, images: [] }),
      image: (id, signal) =>
        new Promise((resolve) => reads.push({ id, signal, resolve })),
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  expect(
    session?.dispatch({ type: "toggle-information", source: "button" }),
  ).toBe("accepted");
  expect(session?.getSnapshot()).toMatchObject({
    informationOpen: true,
    metadataStatus: "loading",
  });
  await vi.waitFor(() => expect(reads).toHaveLength(1));
  session?.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(reads).toHaveLength(2));
  reads[0]?.resolve(details("a"));
  await Promise.resolve();
  expect(session?.getSnapshot().image?.id).toBe("b");
  reads[1]?.resolve(details("b"));
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      metadataStatus: "ready",
      image: { id: "b", o_counter: 0 },
    }),
  );
  session?.dispatch({ type: "previous", source: "button" });
  expect(session?.getSnapshot()).toMatchObject({
    metadataStatus: "ready",
    image: { id: "a", details: "Original description" },
  });
  expect(reads).toHaveLength(2);
  session?.close("unmount");
  expect(session?.getSnapshot().resources.dataRequests).toBe(0);
});

it("reports the measured canvas once and rejects invalid measurements after closing", () => {
  const controller = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1280, height: 800 }),
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  expect(session?.getSnapshot().informationOpen).toBe(false);
  session?.dispatch({
    type: "measure-canvas",
    source: "layout",
    width: 950,
    height: 800,
  });
  expect(session?.getSnapshot().canvas).toEqual({ width: 950, height: 800 });
  expect(
    session?.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: -1,
      height: 800,
    }),
  ).toBe("invalid");
  session?.close("unmount");
  expect(
    session?.dispatch({
      type: "measure-canvas",
      source: "layout",
      width: 0,
      height: 0,
    }),
  ).toBe("ignored");
});

it("waits for unified exit and history reclamation before following an information link", async () => {
  let finishHistory: (() => void) | undefined;
  const controller = createViewerController({
    acquire: () => () =>
      new Promise<void>((resolve) => {
        finishHistory = resolve;
      }),
  });
  controller.open(entry, "a");
  let navigated = false;
  const session = controller.getSession();
  const closed = session?.whenClosed();
  session?.close("link");
  void closed?.then(() => {
    navigated = true;
  });
  await Promise.resolve();
  expect(navigated).toBe(false);
  expect(session?.getSnapshot().status).toBe("closed");
  finishHistory?.();
  await closed;
  expect(navigated).toBe(true);
});

it("keeps newer shared fields while accepting still-missing metadata from an older in-flight read", async () => {
  let finishMetadata: ((image: ViewerImage) => void) | undefined;
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      image: (id) =>
        new Promise((resolve) => {
          if (id === "a") finishMetadata = resolve;
        }),
      page: async () => ({
        totalCount: 2,
        images: [
          { id: "a", title: "Newer title", paths: { thumbnail: null } },
          { id: "b", paths: { thumbnail: null } },
        ],
      }),
    },
  });
  controller.open({ ...entry, images: [entry.images[0] as ViewerImage] }, "a");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-information", source: "button" });
  session?.dispatch({ type: "next", source: "button" });
  await vi.waitFor(() => expect(session?.getSnapshot().image?.id).toBe("b"));
  finishMetadata?.(details("a"));
  await Promise.resolve();
  session?.dispatch({ type: "previous", source: "button" });
  expect(session?.getSnapshot()).toMatchObject({
    image: { id: "a", title: "Newer title", details: "Original description" },
    metadataStatus: "ready",
  });
  session?.close("unmount");
});

it("keeps the main image available after metadata failure and retries only on explicit request", async () => {
  let attempts = 0;
  let signal: AbortSignal | undefined;
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 2, images: [] }),
      image: async (id, requestSignal) => {
        signal = requestSignal;
        attempts++;
        if (attempts === 1) throw new Error("Offline");
        return details(id);
      },
    },
  });
  controller.open(entry, "a");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-information", source: "button" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "ready",
      metadataStatus: "failed",
      image: { id: "a" },
    }),
  );
  expect(attempts).toBe(1);
  session?.dispatch({ type: "retry-metadata", source: "button" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot().metadataStatus).toBe("ready"),
  );
  expect(attempts).toBe(2);
  expect(signal?.aborted).toBe(false);
  session?.close("unmount");
});

it("lets information retry a shared image-data failure without leaving a stale loading message", async () => {
  let failed = true;
  const controller = createViewerController({
    acquire: () => () => {},
    data: {
      page: async () => ({ totalCount: 2, images: [] }),
      image: async (id) => {
        if (failed) throw new Error("Offline");
        return details(id);
      },
    },
  });
  controller.open({ ...entry, images: [{ id: "a", paths: {} }] }, "a");
  const session = controller.getSession();
  session?.dispatch({ type: "toggle-information", source: "button" });
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "failed",
      metadataStatus: "failed",
    }),
  );
  failed = false;
  expect(session?.dispatch({ type: "retry-metadata", source: "button" })).toBe(
    "accepted",
  );
  await vi.waitFor(() =>
    expect(session?.getSnapshot()).toMatchObject({
      dataStatus: "ready",
      metadataStatus: "ready",
    }),
  );
  session?.close("unmount");
});
