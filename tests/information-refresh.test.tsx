import * as React from "react";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createInformationPanel } from "../src/ui/information-panel";
import {
  createViewerController,
  type ViewerImage,
} from "../src/viewer/session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("preserves metadata controls while a rating edit refreshes the filtered browsing set", async () => {
  const image: ViewerImage = {
    id: "rated",
    title: "Rated image",
    paths: {},
    visual_files: [],
    rating100: 60,
    o_counter: 2,
    code: null,
    date: null,
    photographer: null,
    details: null,
    urls: [],
    performers: [],
    galleries: [],
    studio: null,
    tags: [],
  };
  let finishRefresh:
    | ((page: { totalCount: number; images: ViewerImage[] }) => void)
    | undefined;
  const controller = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1440, height: 900 }),
    data: {
      page: () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
      image: async () => image,
    },
    metadata: {
      rate: async (id, rating100) => ({ id, rating100 }),
      rating: async () => ({
        id: image.id,
        rating100: image.rating100 ?? null,
      }),
      synchronize() {},
      failure() {},
      oCount: {
        write: async (id) => ({ id, o_counter: 3 }),
        read: async (id) => ({ id, o_counter: 2 }),
        synchronize() {},
      },
    },
  });
  const opened = controller.open(
    {
      listId: "rated-images",
      generation: 1,
      kind: "images",
      totalCount: 1,
      images: [image],
      variables: {
        filter: { page: 1, per_page: 25 },
        image_filter: { rating100: { value: 20, modifier: "GREATER_THAN" } },
      },
    },
    image.id,
  ).session;
  if (!opened) throw new Error("Viewer session did not open");
  const session = opened;
  session.dispatch({ type: "toggle-information", source: "button" });
  const Panel = createInformationPanel({
    React,
    ReactDOM: { createPortal },
    libraries: { Intl: { useIntl: () => ({ locale: "en" }) } },
    hooks: { useToast: () => ({ toast() {} }) },
    Event: new EventTarget(),
    patch: { instead() {} },
  });
  function App() {
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      session.getSnapshot,
    );
    return <Panel session={session} snapshot={snapshot} locale="en" />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const controls = () =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        ".glide-information-actions button",
      ),
    );
  try {
    await act(async () => root.render(<App />));
    const before = controls();
    const more = container.querySelector<HTMLButtonElement>(
      ".glide-o-count-more",
    );
    await act(async () => more?.click());
    expect(more?.getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(".glide-rating-star:nth-child(4)")
        ?.click(),
    );
    expect(session.getSnapshot().refreshing).toBe(true);
    expect(controls()).toEqual(before);
    expect(before.every((button) => button.disabled)).toBe(true);
    expect(more?.getAttribute("aria-expanded")).toBe("true");
    expect(
      session.dispatch({ type: "increment-o-count", source: "o-count" }),
    ).toBe("ignored");
    expect(
      session.dispatch({
        type: "set-rating",
        value: "2",
        system: "stars",
        source: "rating",
      }),
    ).toBe("ignored");
    await act(async () =>
      finishRefresh?.({ totalCount: 1, images: [{ ...image, rating100: 80 }] }),
    );
    expect(session.getSnapshot().refreshing).toBe(false);
    expect(controls()).toEqual(before);
    expect(before.every((button) => !button.disabled)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    session.close("unmount");
  }
});
