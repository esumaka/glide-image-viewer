import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserLease } from "../src/host/browser/browser";
import {
  createViewerController,
  type EntrySnapshot,
} from "../src/viewer/session";

const entry: EntrySnapshot = {
  listId: "images-1",
  generation: 1,
  kind: "images",
  variables: { filter: { page: 1, per_page: 25 }, image_filter: {} },
  totalCount: 2,
  images: [
    { id: "a", paths: {} },
    { id: "b", paths: {} },
  ],
};

afterEach(() => {
  document.body.style.overflow = "";
});

describe("viewer history", () => {
  it("keeps a source query replacement in the same session without reclaiming host history", () => {
    history.replaceState({ key: "source-query" }, "", "/images?q=before");
    const events = new EventTarget();
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    controller.open(entry, "a");
    const session = controller.getSession();
    const hostState = { key: "updated-query", state: { retained: true } };
    history.replaceState(hostState, "", "/images?q=after&p=2");
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: { pathname: "/images", search: "?q=after&p=2", hash: "" },
          },
        },
      }),
    );
    expect(controller.getSession()).toBe(session);
    expect(session?.getSnapshot().collectionVersion).toBe(1);
    const nextHostState = { key: "updated-sort", state: { retained: true } };
    history.replaceState(
      nextHostState,
      "",
      "/images?q=after&p=2&sort=created_at",
    );
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: {
              pathname: "/images",
              search: "?q=after&p=2&sort=created_at",
              hash: "",
            },
          },
        },
      }),
    );
    expect(controller.getSession()).toBe(session);
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    session?.close("button");
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(nextHostState);
    expect(back).not.toHaveBeenCalled();
  });

  it("reclaims its own history entry exactly once after a pull-down close", async () => {
    const hostState = { key: "list-before-pull-down", state: { page: 4 } };
    history.replaceState(hostState, "", location.href);
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    const session = controller.getSession();
    session?.close("pull-down");
    session?.close("pull-down");
    expect(back).toHaveBeenCalledTimes(1);
    history.replaceState(hostState, "", location.href);
    window.dispatchEvent(new PopStateEvent("popstate", { state: hostState }));
    await session?.whenClosed();
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(hostState);
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps a queued reopen when the Router effect precedes the browser popstate event", async () => {
    const hostState = { key: "router-early-effect" };
    history.replaceState(hostState, "", location.href);
    vi.spyOn(history, "back").mockImplementation(() => {});
    const events = new EventTarget();
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    controller.open(entry, "a");
    controller.open(entry, "b");
    history.replaceState({ ...hostState }, "", location.href);
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: {
              pathname: location.pathname,
              search: location.search,
              hash: location.hash,
              key: hostState.key,
            },
          },
        },
      }),
    );
    expect(controller.getSession()).toBeNull();
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: history.state }),
    );
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot()).toMatchObject({
        status: "open",
        image: { id: "b" },
      }),
    );
    controller.getSession()?.close("unmount");
  });

  it("keeps the final reopen when the host location effect runs before the reclaim popstate listener", async () => {
    const originalState = { key: "router-list-before-pop" };
    history.replaceState(originalState, "", location.href);
    vi.spyOn(history, "back").mockImplementation(() => {});
    const events = new EventTarget();
    const hostPopState = () =>
      events.dispatchEvent(
        new CustomEvent("stash:location", {
          detail: {
            data: {
              location: {
                pathname: location.pathname,
                search: location.search,
                hash: location.hash,
                key: originalState.key,
              },
            },
          },
        }),
      );
    window.addEventListener("popstate", hostPopState);
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    try {
      controller.open(entry, "a");
      controller.open(entry, "b");
      history.replaceState(originalState, "", location.href);
      window.dispatchEvent(
        new PopStateEvent("popstate", { state: originalState }),
      );
      await vi.waitFor(() =>
        expect(controller.getSession()?.getSnapshot()).toMatchObject({
          status: "open",
          image: { id: "b" },
        }),
      );
    } finally {
      window.removeEventListener("popstate", hostPopState);
      controller.getSession()?.close("unmount");
    }
  });

  it("cancels a queued reopen and detaches its history observers on pagehide", async () => {
    const events = new EventTarget();
    const add = vi.spyOn(events, "addEventListener");
    const remove = vi.spyOn(events, "removeEventListener");
    vi.spyOn(history, "back").mockImplementation(() => {});
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    controller.open(entry, "a");
    controller.getSession()?.close("button");
    controller.open(entry, "b");
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    expect(controller.getSession()).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(
      remove.mock.calls.filter(([name]) => name === "stash:location"),
    ).toHaveLength(
      add.mock.calls.filter(([name]) => name === "stash:location").length,
    );
  });

  it("adds one same-URL entry while preserving all host state fields", () => {
    const hostState = {
      key: "host-key",
      state: { search: "portrait" },
      other: 7,
    };
    history.replaceState(hostState, "", location.href);
    const before = history.length;
    const url = location.href;
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    expect(history.length).toBe(before + 1);
    expect(location.href).toBe(url);
    expect(history.state).toMatchObject(hostState);
    expect(history.state).not.toEqual(hostState);
    expect(controller.open(entry, "a").status).toBe("ignored");
    expect(history.length).toBe(before + 1);
    controller.getSession()?.close("unmount");
  });

  it("opens when randomUUID is unavailable on an insecure origin", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: window.crypto.getRandomValues.bind(window.crypto),
    });
    try {
      const controller = createViewerController(
        createBrowserLease(document, new EventTarget()),
      );
      expect(controller.open(entry, "a").status).toBe("accepted");
      controller.getSession()?.close("unmount");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("closes on Back without another traversal and remains closed on Forward", async () => {
    const hostState = { key: "list", state: { page: 2 } };
    history.replaceState(hostState, "", location.href);
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    history.back();
    await vi.waitFor(() => expect(controller.getSession()).toBeNull());
    expect(history.state).toEqual(hostState);
    history.forward();
    await new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    expect(controller.getSession()).toBeNull();
    expect(history.state).toMatchObject(hostState);
    expect(history.state).not.toEqual(hostState);
  });

  it("waits for a delayed close traversal and opens only the final requested image", async () => {
    const hostState = { key: "list-before-close", state: { page: 3 } };
    history.replaceState(hostState, "", location.href);
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    const old = controller.getSession();
    old?.close("button");
    old?.close("button");
    controller.open(entry, "b");
    controller.open({ ...entry, generation: 2 }, "a");
    expect(controller.getSession()?.getSnapshot().status).not.toBe("open");
    expect(back).toHaveBeenCalledTimes(1);
    history.replaceState(hostState, "", location.href);
    window.dispatchEvent(new PopStateEvent("popstate", { state: hostState }));
    await vi.waitFor(() =>
      expect(controller.getSession()?.getSnapshot()).toMatchObject({
        status: "open",
        image: { id: "a" },
        entry: { generation: 2 },
      }),
    );
    const current = controller.getSession();
    old?.close("unmount");
    window.dispatchEvent(new PopStateEvent("popstate", { state: hostState }));
    expect(controller.getSession()).toBe(current);
    current?.close("unmount");
  });

  it("ignores a delayed same-route host event but cleans up a real route change", () => {
    const events = new EventTarget();
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    controller.open(entry, "a");
    const session = controller.getSession();
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: {
              pathname: location.pathname,
              search: location.search,
              hash: location.hash,
              key: "old-router-key",
            },
          },
        },
      }),
    );
    expect(controller.getSession()).toBe(session);
    const nextState = { key: "details", state: { otherDialog: true } };
    history.pushState(nextState, "", "/images/next");
    const back = vi.spyOn(history, "back");
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: { pathname: "/images/next", search: "", hash: "" },
          },
        },
      }),
    );
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(nextState);
    expect(back).not.toHaveBeenCalled();
  });

  it("does not reclaim another plugin's entry even when it copied the viewer state", () => {
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    const foreignState = {
      ...history.state,
      key: "other-popup",
      state: { popup: "other" },
    };
    history.pushState(foreignState, "", location.href);
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const replace = vi.spyOn(history, "replaceState");
    controller.getSession()?.close("button");
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(foreignState);
    expect(back).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("cancels a queued reopen when navigation happens during delayed history reclamation", async () => {
    const events = new EventTarget();
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    vi.spyOn(history, "back").mockImplementation(() => {});
    controller.open(entry, "a");
    controller.getSession()?.close("button");
    controller.open(entry, "b");
    const destination = { key: "navigated", state: { destination: true } };
    history.pushState(destination, "", "/tags/1");
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: { location: { pathname: "/tags/1", search: "", hash: "" } },
        },
      }),
    );
    window.dispatchEvent(new PopStateEvent("popstate", { state: destination }));
    await Promise.resolve();
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(destination);
  });

  it("removes only its marker and finishes cleanup when the browser rejects Back", async () => {
    const hostState = { key: "host-back-error", state: { pausedDialog: true } };
    history.replaceState(hostState, "", location.href);
    vi.spyOn(history, "back").mockImplementation(() => {
      throw new Error("History traversal unavailable");
    });
    const controller = createViewerController(
      createBrowserLease(document, new EventTarget()),
    );
    controller.open(entry, "a");
    controller.getSession()?.close("button");
    await Promise.resolve();
    expect(controller.getSession()).toBeNull();
    expect(history.state).toEqual(hostState);
    expect(document.body.style.overflow).toBe("");
  });

  it("ignores an old host location effect after a new route has opened its session", () => {
    history.replaceState({ key: "new-route" }, "", "/images?new=1");
    const events = new EventTarget();
    const controller = createViewerController(
      createBrowserLease(document, events),
    );
    controller.open(entry, "b");
    const session = controller.getSession();
    events.dispatchEvent(
      new CustomEvent("stash:location", {
        detail: {
          data: {
            location: { pathname: "/galleries/old", search: "", hash: "" },
          },
        },
      }),
    );
    expect(controller.getSession()).toBe(session);
    session?.close("unmount");
  });
});
