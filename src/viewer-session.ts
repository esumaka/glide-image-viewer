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
  | "error"
  | "replaced";

export interface ViewerSnapshot {
  readonly status: "open" | "closed";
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
  acquire(session: ViewerSession): () => void;
  readonly thumbnail?: ThumbnailBoundary;
}

export function createViewerController(browser: BrowserLease) {
  let active: ViewerSession | null = null;
  const subscribers = new Set<() => void>();
  const publish = () => {
    for (const listener of subscribers) listener();
  };

  return {
    getSession: () => active,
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
        current?.entry.listId === entry.listId &&
        current.entry.generation === entry.generation &&
        current.image.id === imageId
      )
        return { status: "ignored", session: active ?? undefined };
      active?.close("replaced");
      const media = createMediaResources(browser.thumbnail);
      let snapshot: ViewerSnapshot = Object.freeze({
        status: "open",
        ...collection.getSnapshot(),
        media: media.getSnapshot(),
      });
      const listeners = new Set<() => void>();
      const unsubscribeMedia = media.subscribe(() => {
        if (snapshot.status === "closed") return;
        snapshot = Object.freeze({ ...snapshot, media: media.getSnapshot() });
        for (const listener of listeners) listener();
      });
      let release = () => {};
      const session: ViewerSession = {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        dispatch(command) {
          if (snapshot.status === "closed") return "ignored";
          session.close(command.source === "button" ? "button" : "escape");
          return "accepted";
        },
        close() {
          if (snapshot.status === "closed") return;
          unsubscribeMedia();
          media.dispose();
          collection.dispose();
          snapshot = Object.freeze({
            ...snapshot,
            ...collection.getSnapshot(),
            status: "closed",
            media: media.getSnapshot(),
          });
          if (active === session) active = null;
          release();
          for (const listener of listeners) listener();
          listeners.clear();
          publish();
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
}
