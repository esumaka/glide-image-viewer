import { expect, it } from "vitest";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer-session";

const entry: EntrySnapshot = {
  listId: "wheel",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
  totalCount: 10,
  images: Array.from({ length: 10 }, (_, index) => ({
    id: String(index + 1),
    paths: {},
  })),
};

it("advances one image for a mouse wheel notch and accumulates continuous trackpad CSS pixels", () => {
  const session = createViewerController({ acquire: () => () => {} }).open(
    entry,
    "3",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 800,
    height: 600,
    source: "layout",
  });
  expect(
    session.handleFilmstripInput({
      type: "wheel",
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
    }),
  ).toBe("accepted");
  expect(session.getSnapshot().position).toBe(4);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 0,
    deltaY: 240,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(7);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 39,
    deltaY: 0,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(7);
  session.handleFilmstripInput({
    type: "wheel",
    deltaX: 41,
    deltaY: 0,
    deltaMode: 0,
  });
  expect(session.getSnapshot().position).toBe(8);
  session.close("unmount");
});
