import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createFilmstripUI } from "../src/ui/filmstrip";
import { createViewerController } from "../src/viewer-session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers localized filmstrip selection through the same viewer session", async () => {
  const Filmstrip = createFilmstripUI(React);
  const session = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "film-ui",
      generation: 1,
      kind: "images",
      totalCount: 2,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        { id: "a", paths: {} },
        { id: "b", paths: {} },
      ],
    },
    "a",
  ).session;
  if (!session) throw new Error("Session did not open");
  session.dispatch({
    type: "measure-canvas",
    width: 390,
    height: 844,
    source: "layout",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<Filmstrip session={session} locale="zh-TW" />),
  );
  const second = container.querySelector(
    'button[aria-label="選擇第 2 張圖片"]',
  );
  expect(second).not.toBeNull();
  await act(async () =>
    second?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(session.getSnapshot().position).toBe(2);
  expect(container.querySelectorAll("button")).toHaveLength(2);
  await act(async () => root.unmount());
  session.close("unmount");
});
