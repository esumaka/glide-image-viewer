import { createBrowsingSet } from "./browsing-set";
import {
  createMediaResources,
  type MediaSnapshot,
  type ThumbnailBoundary,
} from "./media-resources";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface ViewerImage {
  readonly id: string;
  readonly title?: string | null;
  readonly paths: { readonly thumbnail?: string | null };
}

export interface EntrySnapshot {
  readonly listId: string;
  readonly generation: number;
  readonly kind: "images" | "gallery" | "performer";
  readonly variables: {
    readonly filter: {
      readonly q?: string;
      readonly page: number;
      readonly per_page: number;
      readonly sort?: string;
      readonly direction?: "ASC" | "DESC";
    };
    readonly image_filter: { readonly [key: string]: JsonValue };
  };
  readonly totalCount: number;
  readonly images: readonly ViewerImage[];
  readonly imageOffset?: number;
}

export type CloseReason =
  | "button"
  | "escape"
  | "unmount"
  | "navigation"
  | "history"
  | "error"
  | "replaced";

export interface ViewerSnapshot {
  readonly status: "open" | "closing" | "closed";
  readonly entry: EntrySnapshot;
  readonly image: ViewerImage;
  readonly position: number;
  readonly totalCount: number;
  readonly media: MediaSnapshot;
}

export interface ViewerSession {
  getSnapshot(): ViewerSnapshot;
  subscribe(listener: () => void): () => void;
  dispatch(command: {
    readonly type: "close";
    readonly source: "button" | "keyboard";
  }): "accepted" | "ignored";
  close(reason: CloseReason): void;
}

export interface BrowserLease {
  acquire(
    session: ViewerSession,
  ): (reason: CloseReason) => void | Promise<void>;
  readonly thumbnail?: ThumbnailBoundary;
}

export interface ViewerLifecycleBoundary {
  exit?(snapshot: ViewerSnapshot, signal: AbortSignal): Promise<void>;
}

export function createViewerController(
  browser: BrowserLease,
  lifecycle: ViewerLifecycleBoundary = {},
) {
  let active: ViewerSession | null = null;
  let settling = false;
  let settlingSession: ViewerSession | null = null;
  let pending: { entry: EntrySnapshot; imageId: string } | null = null;
  const subscribers = new Set<() => void>();
  const publish = () => {
    for (const listener of subscribers) listener();
  };

  const controller = {
    getSession: () => active,
    closeEntry(listId: string) {
      if (pending?.entry.listId === listId) pending = null;
      if (active?.getSnapshot().entry.listId === listId)
        active.close("unmount");
    },
    subscribe(listener: () => void) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    open(
      entry: EntrySnapshot,
      imageId: string,
    ): { status: "accepted" | "ignored" | "invalid"; session?: ViewerSession } {
      const collection = createBrowsingSet(entry, imageId);
      if (!collection) return { status: "invalid" };
      const current = active?.getSnapshot();
      if (
        current?.status === "open" &&
        current?.entry.listId === entry.listId &&
        current.entry.generation === entry.generation &&
        current.image.id === imageId
      )
        return { status: "ignored", session: active ?? undefined };
      if (active || settling) {
        pending = { entry: collection.getSnapshot().entry, imageId };
        active?.close("replaced");
        return { status: "accepted" };
      }
      const media = createMediaResources(browser.thumbnail);
      let snapshot: ViewerSnapshot = Object.freeze({
        status: "open",
        ...collection.getSnapshot(),
        media: media.getSnapshot(),
      });
      const listeners = new Set<() => void>();
      const unsubscribeMedia = media.subscribe(() => {
        if (snapshot.status !== "open") return;
        snapshot = Object.freeze({ ...snapshot, media: media.getSnapshot() });
        for (const listener of listeners) listener();
      });
      let release: (reason: CloseReason) => void | Promise<void> = () => {};
      const exitAbort = new AbortController();
      let finish: (() => void) | undefined;
      const session: ViewerSession = {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        dispatch(command) {
          if (snapshot.status !== "open") return "ignored";
          session.close(command.source === "button" ? "button" : "escape");
          return "accepted";
        },
        close(reason) {
          const immediate = [
            "navigation",
            "unmount",
            "error",
            "history",
          ].includes(reason);
          if (snapshot.status === "closed") {
            if (immediate && settlingSession === session) pending = null;
            return;
          }
          if (snapshot.status === "closing") {
            if (immediate) {
              pending = null;
              exitAbort.abort();
              finish?.();
            }
            return;
          }
          settling = true;
          settlingSession = session;
          unsubscribeMedia();
          media.stop();
          snapshot = Object.freeze({
            ...snapshot,
            status: "closing",
            media: media.getSnapshot(),
          });
          if (immediate) pending = null;
          const drain = () => {
            settling = false;
            settlingSession = null;
            const next = pending;
            pending = null;
            if (next) controller.open(next.entry, next.imageId);
          };
          finish = () => {
            if (snapshot.status === "closed") return;
            media.dispose();
            collection.dispose();
            snapshot = Object.freeze({
              ...snapshot,
              ...collection.getSnapshot(),
              status: "closed",
              media: media.getSnapshot(),
            });
            if (active === session) active = null;
            let completion: void | Promise<void>;
            try {
              completion = release(
                exitAbort.signal.aborted ? "unmount" : reason,
              );
            } catch {
              completion = undefined;
            }
            for (const listener of listeners) listener();
            listeners.clear();
            publish();
            if (completion) void completion.then(drain, drain);
            else drain();
          };
          for (const listener of listeners) listener();
          if (snapshot.status === "closed") return;
          if (!immediate && lifecycle.exit) {
            try {
              void lifecycle
                .exit(snapshot, exitAbort.signal)
                .then(finish, finish);
            } catch {
              finish();
            }
          } else finish();
        },
      };
      active = session;
      try {
        release = browser.acquire(session);
      } catch {
        session.close("error");
        return { status: "invalid" };
      }
      media.start(snapshot.image.paths.thumbnail);
      publish();
      return { status: "accepted", session };
    },
  };
  return controller;
}
