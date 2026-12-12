import * as React from "react";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createInformationPanel } from "../src/ui/information-panel";
import { createInformationText } from "../src/ui/information-text";
import { createViewerController } from "../src/viewer/session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the measured title visible until its replacement is measured", async () => {
  const { PanelTitle } = createInformationText(React);
  let frame: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frame = callback;
    return 1;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 260,
    bottom: 60,
    width: 260,
    height: 60,
    toJSON() {},
  });
  vi.spyOn(window, "getComputedStyle").mockReturnValue(
    Object.assign(document.createElement("div").style, { lineHeight: "20px" }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<PanelTitle text="A measured multiline title" active />),
    );
    await act(async () => frame?.(0));
    const displayed = () =>
      container.querySelector(".glide-title-text")?.textContent;
    expect(displayed()).toBe("A measured multiline title");
    await act(async () =>
      root.render(<PanelTitle text="The next multiline title" active />),
    );
    expect(displayed()).toBe("A measured multiline title");
    await act(async () => frame?.(16));
    expect(displayed()).toBe("The next multiline title");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reuses a fitted title when returning to unchanged text and typography", async () => {
  const { PanelTitle } = createInformationText(React);
  let frame: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frame = callback;
    return 1;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 260,
    bottom: 20,
    width: 260,
    height: 20,
    toJSON() {},
  });
  vi.spyOn(window, "getComputedStyle").mockReturnValue(
    Object.assign(document.createElement("div").style, { lineHeight: "20px" }),
  );
  const reads = vi.spyOn(Element.prototype, "scrollWidth", "get");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    for (const text of ["First title", "Second title"]) {
      await act(async () => root.render(<PanelTitle text={text} active />));
      await act(async () => frame?.(0));
    }
    const before = reads.mock.calls.length;
    await act(async () =>
      root.render(<PanelTitle text="First title" active />),
    );
    await act(async () => frame?.(0));
    expect(container.querySelector(".glide-title-text")?.textContent).toBe(
      "First title",
    );
    expect(reads.mock.calls.length).toBe(before);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("limits changing panel content to five updates per second and delivers the final selection", async () => {
  vi.useFakeTimers();
  const opened = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1200, height: 800 }),
  }).open(
    {
      listId: "panel-performance",
      generation: 1,
      kind: "images",
      totalCount: 30,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: Array.from({ length: 30 }, (_, index) => ({
        id: String(index),
        title: `Title ${index}`,
        paths: {},
      })),
    },
    "0",
  ).session;
  if (!opened) throw new Error("Session did not open");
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
  try {
    await act(async () => root.render(<App />));
    let previous = container.querySelector("a")?.getAttribute("title");
    const changes: number[] = [];
    for (let step = 1; step <= 25; step++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(40);
        session.dispatch({ type: "next", source: "button" });
      });
      const current = container.querySelector("a")?.getAttribute("title");
      if (current !== previous) changes.push(step * 40);
      previous = current;
    }
    expect(changes.length).toBeLessThanOrEqual(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(container.querySelector("a")?.getAttribute("title")).toBe(
      "Title 25",
    );
    await act(async () =>
      session.dispatch({ type: "toggle-information", source: "button" }),
    );
    expect(container.querySelector("aside")?.hidden).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    session.close("unmount");
    vi.useRealTimers();
  }
});

it("does no title or description measurement while hidden, including text changes", async () => {
  const { PanelTitle, Description } = createInformationText(React);
  const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const width = vi.spyOn(Element.prototype, "clientWidth", "get");
  const height = vi.spyOn(Element.prototype, "scrollHeight", "get");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    for (const text of ["First title", "Changed title"]) {
      await act(async () =>
        root.render(
          <>
            <PanelTitle text={text} active={false} />
            <Description text={text} active={false} locale="en" />
          </>,
        ),
      );
    }
    expect(measure).not.toHaveBeenCalled();
    expect(width).not.toHaveBeenCalled();
    expect(height).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("never sends a rating to the current image through a stale panel", async () => {
  vi.useFakeTimers();
  const rate = vi.fn(async (id: string, rating100: number | null) => ({
    id,
    rating100,
  }));
  const opened = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width: 1200, height: 800 }),
    metadata: {
      rate,
      rating: async (id) => ({ id, rating100: null }),
      synchronize() {},
      failure() {},
    },
  }).open(
    {
      listId: "stale-panel",
      generation: 1,
      kind: "images",
      totalCount: 2,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: ["a", "b"].map((id) => ({
        id,
        title: id,
        paths: {},
        rating100: null,
      })),
    },
    "a",
  ).session;
  if (!opened) throw new Error("Session did not open");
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
  try {
    await act(async () => root.render(<App />));
    await act(async () => session.dispatch({ type: "next", source: "button" }));
    expect(container.querySelector("a")?.title).toBe("a");
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".glide-rating-star")?.click(),
    );
    expect(rate).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(container.querySelector("a")?.title).toBe("b");
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".glide-rating-star")?.click(),
    );
    expect(rate).toHaveBeenCalledWith("b", 20, expect.any(AbortSignal));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    session.close("unmount");
    vi.useRealTimers();
  }
});
