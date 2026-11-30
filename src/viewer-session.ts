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
  readonly image: ViewerImage | null;
  readonly position: number;
  readonly totalCount: number;
  readonly dataStatus: "ready" | "loading" | "failed" | "unavailable" | "empty";
  readonly dataRetrying: boolean;
  readonly positionValid: boolean;
  readonly notice:
    | "list-changed"
    | "invalid-position"
    | "wrap-start"
    | "wrap-end"
    | null;
  readonly media: MediaSnapshot;
  readonly resources: {
    readonly cachedRecords: number;
    readonly dataRequests: number;
    readonly queuedDataRequests: number;
  };
}

export interface ViewerSession {
  getSnapshot(): ViewerSnapshot;
  subscribe(listener: () => void): () => void;
  dispatch(command: ViewerCommand): "accepted" | "ignored" | "invalid";
  close(reason: CloseReason): void;
}

export type ViewerCommand =
  | { readonly type: "close"; readonly source: "button" | "keyboard" }
  | { readonly type: "retry-data"; readonly source: "button" }
  | {
      readonly type: "next" | "previous";
      readonly source: "button" | "keyboard";
    }
  | {
      readonly type: "jump";
      readonly position: number;
      readonly source: "position";
    };

export interface ImageDataBoundary {
  page(
    variables: EntrySnapshot["variables"],
    signal: AbortSignal,
  ): Promise<{
    readonly totalCount: number;
    readonly images: readonly ViewerImage[];
  }>;
  image(id: string, signal: AbortSignal): Promise<ViewerImage | null>;
}

export interface BrowserLease {
  acquire(session: ViewerSession): () => void;
  readonly thumbnail?: ThumbnailBoundary;
  readonly data?: ImageDataBoundary;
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
      const collection = createBrowsingSet(entry, imageId, browser.data);
      if (!collection) return { status: "invalid" };
      const current = active?.getSnapshot();
      if (
        current?.entry.listId === entry.listId &&
        current.entry.generation === entry.generation &&
        current.image?.id === imageId
      )
        return { status: "ignored", session: active ?? undefined };
      active?.close("replaced");
      let media = createMediaResources(browser.thumbnail);
      let snapshot: ViewerSnapshot = Object.freeze({
        status: "open",
        ...collection.getSnapshot(),
        media: media.getSnapshot(),
      });
      const listeners = new Set<() => void>();
      const publishSession = () => {
        for (const listener of listeners) listener();
      };
      const onMedia = () => {
        if (snapshot.status === "closed") return;
        snapshot = Object.freeze({ ...snapshot, media: media.getSnapshot() });
        publishSession();
      };
      let unsubscribeMedia = media.subscribe(onMedia);
      const mediaSource = (
        state: Pick<ViewerSnapshot, "image" | "dataStatus">,
      ) =>
        state.dataStatus === "empty" || state.dataStatus === "unavailable"
          ? undefined
          : state.image?.paths.thumbnail;
      const unsubscribeCollection = collection.subscribe(() => {
        if (snapshot.status === "closed") return;
        const next = collection.getSnapshot();
        const changed =
          next.image?.id !== snapshot.image?.id ||
          mediaSource(next) !== mediaSource(snapshot);
        snapshot = Object.freeze({ ...snapshot, ...next });
        if (changed) {
          unsubscribeMedia();
          media.dispose();
          media = createMediaResources(browser.thumbnail);
          snapshot = Object.freeze({ ...snapshot, media: media.getSnapshot() });
          unsubscribeMedia = media.subscribe(onMedia);
          media.start(mediaSource(next));
        }
        publishSession();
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
          if (command.type !== "close") return collection.select(command);
          session.close(command.source === "button" ? "button" : "escape");
          return "accepted";
        },
        close() {
          if (snapshot.status === "closed") return;
          unsubscribeMedia();
          unsubscribeCollection();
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
      media.start(mediaSource(snapshot));
      collection.start();
      publish();
      return { status: "accepted", session };
    },
  };
}
