import {
  type BrowserActionsSnapshot,
  createBrowserActions,
  type FullscreenTarget,
  type OriginalDownloadBoundary,
} from "./browser-actions";
import {
  type BrowsingSetCommand,
  type BrowsingSetSnapshot,
  createBrowsingSet,
} from "./browsing-set";
import {
  createFilmstrip,
  type FilmstripDisplayTarget,
  type FilmstripSnapshot,
} from "./filmstrip";
import { createFilmstripInput, type FilmstripInput } from "./filmstrip-input";
import { createImageInput, type ImageInput } from "./image-input";
import {
  createImageMotion,
  type ImageDisplayTarget,
  type ImageMotionBoundary,
  type ImagePresentation,
} from "./image-motion";
import {
  createImageView,
  type ImageViewCommand,
  type ImageViewSnapshot,
  isImageViewCommand,
} from "./image-view";
import { createInformationMotion } from "./information-motion";
import { createMainSwipe, type MainSwipeSnapshot } from "./main-swipe";
import {
  createMediaResources,
  type MediaSnapshot,
  type ThumbnailBoundary,
} from "./media-resources";
import {
  createMetadataWrites,
  type MetadataWriteBoundary,
  type RatingWriteSnapshot,
} from "./metadata-writes";
import type { VideoBoundary } from "./native-video";
import type { ProgressDisplayTarget } from "./progress-motion";
import { createPullDown } from "./pull-down";
import { createSlideshow, type SlideshowSnapshot } from "./slideshow";
import { browsingIdentity, writeChangesBrowsingSet } from "./viewer-entry";
import {
  loadViewerPreferences,
  type PreferenceStorage,
  saveViewerPreferences,
} from "./viewer-preferences";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export interface ViewerVisualFile {
  readonly id?: string;
  readonly __typename?: "ImageFile" | "VideoFile";
  readonly path?: string;
  readonly basename?: string;
  readonly width: number;
  readonly height: number;
  readonly size?: number;
  readonly video_codec?: string;
}

export interface ViewerEntity {
  readonly id: string;
  readonly name: string;
}

export interface ViewerGallery {
  readonly id: string;
  readonly title?: string | null;
  readonly files?: readonly { readonly path: string }[];
  readonly folder?: { readonly path: string } | null;
}

export interface ViewerImage {
  readonly id: string;
  readonly title?: string | null;
  readonly paths: {
    readonly thumbnail?: string | null;
    readonly image?: string | null;
  };
  readonly code?: string | null;
  readonly date?: string | null;
  readonly photographer?: string | null;
  readonly details?: string | null;
  readonly urls?: readonly string[];
  readonly rating100?: number | null;
  readonly o_counter?: number | null;
  readonly visual_files?: readonly ViewerVisualFile[];
  readonly performers?: readonly ViewerEntity[];
  readonly galleries?: readonly ViewerGallery[];
  readonly studio?: ViewerEntity | null;
  readonly tags?: readonly ViewerEntity[];
}

export interface EntrySnapshot {
  readonly source?: {
    readonly scopeId: string;
    readonly kind:
      | "images"
      | "gallery_images"
      | "performer_images"
      | "studio_images"
      | "tag_images"
      | "gallery_add_images"
      | "galleries"
      | "performer_galleries"
      | "studio_galleries"
      | "tag_galleries"
      | "gallery_chapter"
      | "scene_gallery";
    readonly entityId?: string;
    readonly galleryId?: string;
    readonly chapterId?: string;
    readonly excludedGalleryId?: string;
  };
  readonly listId: string;
  readonly generation: number;
  readonly kind:
    | "images"
    | "gallery"
    | "performer"
    | "studio"
    | "tag"
    | "gallery_add";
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
  readonly totalCount: number | null;
  readonly images: readonly ViewerImage[];
  readonly imageOffset?: number;
  readonly targetPosition?: number;
  readonly intent?:
    | "image"
    | "image-preview"
    | "image-wall"
    | "scene-image"
    | "gallery-start"
    | "gallery-position"
    | "gallery-button"
    | "gallery-cover"
    | "gallery-scrubber"
    | "chapter";
}

export type CloseReason =
  | "button"
  | "link"
  | "escape"
  | "pull-down"
  | "unmount"
  | "navigation"
  | "history"
  | "error"
  | "replaced";

export interface ViewerSnapshot extends BrowsingSetSnapshot {
  readonly slideshow: SlideshowSnapshot;
  readonly status: "open" | "closing" | "closed";
  readonly media: MediaSnapshot;
  readonly filmstrip: FilmstripSnapshot;
  readonly browserActions: BrowserActionsSnapshot;
  readonly mainSwipe: MainSwipeSnapshot & {
    readonly items: readonly {
      readonly coordinate: number;
      readonly position: number;
      readonly imageId: string | null;
      readonly title: string | null;
      readonly url: string | null;
      readonly fallbackUrl: string | null | undefined;
      readonly pose: ImagePresentation | null;
    }[];
  };
  readonly controlsVisible: boolean;
  readonly informationOpen: boolean;
  readonly information: {
    readonly visible: boolean;
    readonly dragging: boolean;
    readonly settling: boolean;
  };
  readonly ratingEditable: boolean;
  readonly oCountEditable: boolean;
  readonly oCountWrite: RatingWriteSnapshot;
  readonly ratingWrite: RatingWriteSnapshot;
  readonly extensionOpen: boolean;
  readonly canvas: { readonly width: number; readonly height: number } | null;
  readonly view: ImageViewSnapshot;
}

export interface ViewerSession {
  getSnapshot(): ViewerSnapshot;
  subscribe(listener: () => void): () => void;
  dispatch(command: ViewerCommand): "accepted" | "ignored" | "invalid";
  close(reason: CloseReason): void;
  whenClosed(): Promise<void>;
  attachFilmstripDisplay(target: FilmstripDisplayTarget): () => void;
  attachImageDisplay(target: ImageDisplayTarget): () => void;
  attachInformationDisplay(target: ProgressDisplayTarget): () => void;
  attachCloseDisplay(target: ProgressDisplayTarget): () => void;
  attachMainSwipeDisplay(target: ProgressDisplayTarget): () => void;
  attachFullscreenTarget(target: FullscreenTarget): () => void;
  attachVideoDisplay(target: HTMLElement): () => void;
  handleInformationInput(input: ImageInput): "accepted" | "ignored" | "invalid";
  handleInput(input: ImageInput): "accepted" | "ignored" | "invalid";
  handleFilmstripInput(
    input: FilmstripInput,
  ): "accepted" | "ignored" | "invalid";
}

export type ViewerCommand =
  | BrowsingSetCommand
  | {
      readonly type: "toggle-slideshow";
      readonly source: "button" | "keyboard";
    }
  | {
      readonly type: "set-slideshow-delay";
      readonly value: string;
      readonly source: "menu";
    }
  | { readonly type: "toggle-slideshow-loop"; readonly source: "menu" }
  | { readonly type: "toggle-slideshow-random"; readonly source: "menu" }
  | { readonly type: "play-video"; readonly source: "button" }
  | { readonly type: "stop-video"; readonly source: "slideshow" }
  | {
      readonly type: "select-filmstrip";
      readonly position: number;
      readonly source: "filmstrip";
    }
  | { readonly type: "retry-o-count"; readonly source: "o-count" }
  | { readonly type: "increment-o-count"; readonly source: "o-count" }
  | { readonly type: "decrement-o-count"; readonly source: "o-count" }
  | { readonly type: "reset-o-count"; readonly source: "o-count" }
  | ImageViewCommand
  | { readonly type: "download-original"; readonly source: "menu" }
  | { readonly type: "dismiss-browser-error"; readonly source: "button" }
  | {
      readonly type: "toggle-fullscreen";
      readonly source: "button" | "keyboard";
    }
  | { readonly type: "toggle-extension"; readonly source: "menu" }
  | {
      readonly type: "set-visible-media";
      readonly imageIds: readonly string[];
      readonly source: "layout";
    }
  | {
      readonly type: "set-originals-paused";
      readonly paused: boolean;
      readonly source: "filmstrip";
    }
  | {
      readonly type: "set-rating";
      readonly value: string;
      readonly system: "stars" | "decimal";
      readonly source: "rating";
    }
  | {
      readonly type: "measure-canvas";
      readonly source: "layout";
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: "toggle-information";
      readonly source: "button" | "keyboard";
    }
  | { readonly type: "close"; readonly source: "button" | "keyboard" }
  | {
      readonly type: "retry-media";
      readonly target: "thumbnail" | "original" | "failed";
      readonly source: "button";
    };

export interface ImageDataBoundary {
  readonly mediaFields?: boolean;
  galleryImage?(
    galleryId: string,
    index: number,
    signal: AbortSignal,
  ): Promise<ViewerImage | null>;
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
  readonly preferences?: PreferenceStorage;
  readonly random?: () => number;
  readonly visibility?: {
    visible(): boolean;
    subscribe(listener: () => void): () => void;
  };
  readonly video?: VideoBoundary;
  readonly download?: OriginalDownloadBoundary;
  readonly metadata?: MetadataWriteBoundary;
  acquire(
    session: ViewerSession,
  ): (reason: CloseReason) => void | Promise<void>;
  readonly thumbnail?: ThumbnailBoundary;
  readonly data?: ImageDataBoundary;
  readonly motion?: ImageMotionBoundary;
  viewport?(): { readonly width: number; readonly height: number };
}

export interface ViewerLifecycleBoundary {
  exit?(snapshot: ViewerSnapshot, signal: AbortSignal): Promise<void>;
}

export function createViewerController(
  browser: BrowserLease,
  lifecycle: ViewerLifecycleBoundary = {},
) {
  const writes = createMetadataWrites(browser.metadata);
  let active: ViewerSession | null = null;
  let settling = false;
  let settlingSession: ViewerSession | null = null;
  let pending: { entry: EntrySnapshot; imageId: string } | null = null;
  const refreshers = new WeakMap<
    ViewerSession,
    NonNullable<ReturnType<typeof createBrowsingSet>>["refresh"]
  >();
  const subscribers = new Set<() => void>();
  const publish = () => {
    for (const listener of subscribers) listener();
  };

  const controller = {
    getSession: () => active,
    refresh(
      entry: EntrySnapshot,
      changeKey: string,
    ): "accepted" | "ignored" | "invalid" {
      return active
        ? (refreshers.get(active)?.(entry, changeKey) ?? "invalid")
        : "invalid";
    },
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
      const collection = createBrowsingSet(
        entry,
        imageId,
        browser.data,
        !!browser.thumbnail,
        writes,
      );
      if (!collection) return { status: "invalid" };
      const current = active?.getSnapshot();
      if (
        current?.status === "open" &&
        current?.entry.listId === entry.listId &&
        browsingIdentity(current.entry) === browsingIdentity(entry) &&
        (entry.targetPosition !== undefined
          ? current.position === entry.targetPosition &&
            (!imageId || current.image?.id === imageId)
          : current.image?.id === imageId)
      ) {
        collection.dispose();
        return { status: "ignored", session: active ?? undefined };
      }
      if (active || settling) {
        const index =
          entry.targetPosition === undefined
            ? entry.images.findIndex((image) => image.id === imageId)
            : entry.targetPosition -
              (entry.variables.filter.page - 1) *
                entry.variables.filter.per_page -
              (entry.imageOffset ?? 0) -
              1;
        const start = Math.max(
          0,
          Math.min(index - 500, entry.images.length - 1000),
        );
        pending = {
          entry: {
            ...entry,
            images: entry.images.slice(start, start + 1000),
            imageOffset: (entry.imageOffset ?? 0) + start,
          },
          imageId,
        };
        collection.dispose();
        active?.close("replaced");
        return { status: "accepted" };
      }
      const media = createMediaResources(
        browser.thumbnail,
        browser.video,
        browser.motion,
      );
      const preferences = loadViewerPreferences(browser.preferences);
      let extensionPreference = preferences.extensionOpen;
      const view = createImageView();
      const filmstrip = createFilmstrip(browser.motion, () => publishSession());
      let animateFilmstrip = true;
      let swipe: ReturnType<typeof createMainSwipe> | undefined;
      let swipeTarget: ProgressDisplayTarget | null = null;
      let swipeOrigin = 0;
      let filmstripNative = false;
      const outgoingPoses = new Map<number, ImagePresentation>();
      let interactionBusy = () => false;
      const imageMotion = createImageMotion(browser.motion, () =>
        publishSession(),
      );
      const slideshow = createSlideshow(
        (position) =>
          collection.select(
            position === undefined
              ? { type: "next", source: "button" }
              : { type: "jump", position, source: "position" },
          ),
        () => publishSession(),
        browser.random,
        preferences,
      );
      const browserActions = createBrowserActions(() => {
        if (snapshot.status !== "open") return;
        snapshot = Object.freeze({
          ...snapshot,
          browserActions: browserActions.getSnapshot(),
        });
        publishSession();
      }, browser.download);
      let snapshot: ViewerSnapshot = Object.freeze({
        status: "open",
        slideshow: slideshow.getSnapshot(),
        ...collection.getSnapshot(),
        media: media.getSnapshot(),
        filmstrip: filmstrip.getSnapshot(),
        browserActions: browserActions.getSnapshot(),
        mainSwipe: Object.freeze({
          active: false,
          settling: false,
          committed: false,
          coordinate: 0,
          items: Object.freeze([]),
        }),
        controlsVisible: true,
        informationOpen: false,
        information: {
          visible: false,
          dragging: false,
          settling: false,
        },
        ratingEditable:
          writes.enabled && collection.getSnapshot().totalCountKnown,
        oCountEditable:
          writes.oCountEnabled && collection.getSnapshot().totalCountKnown,
        oCountWrite: writes.getSnapshot(
          collection.getSnapshot().image?.id,
          "o_counter",
        ),
        ratingWrite: writes.getSnapshot(collection.getSnapshot().image?.id),
        extensionOpen:
          extensionPreference ?? (browser.viewport?.().width ?? 0) >= 1024,
        canvas: null,
        view: view.getSnapshot(),
      });
      const presentImage = (animate = false, snapPrevious = false) => {
        const zoom = snapshot.view.zoom;
        const size = snapshot.media.dimensions;
        imageMotion.present(
          snapshot.view.enabled && zoom !== null && size
            ? {
                ...size,
                zoom,
                rotation: snapshot.view.rotation,
                offset: snapshot.view.offset,
              }
            : null,
          animate,
          snapPrevious,
        );
      };
      const listeners = new Set<() => void>();
      const savePreferences = () => {
        const { delay, loop, random } = slideshow.getSnapshot();
        saveViewerPreferences(browser.preferences, {
          delay,
          loop,
          random,
          extensionOpen: extensionPreference,
        });
      };
      let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
      const syncSlideshow = () => {
        if (snapshot.refreshFailed) slideshow.stop();
        if (
          snapshot.media.thumbnail.status === "failed" &&
          snapshot.media.original.status === "failed"
        )
          slideshow.stop();
        const next = slideshow.update(
          snapshot.position,
          snapshot.totalCount,
          snapshot.media.display !== "placeholder",
          snapshot.refreshing ||
            !snapshot.totalCountKnown ||
            interactionBusy() ||
            imageMotion.busy() ||
            browser.visibility?.visible() === false,
        );
        if (next === snapshot.slideshow) return false;
        snapshot = Object.freeze({ ...snapshot, slideshow: next });
        return true;
      };
      let transactionDepth = 0;
      let publicationPending = false;
      const transaction = <Result>(update: () => Result): Result => {
        transactionDepth++;
        try {
          return update();
        } finally {
          transactionDepth--;
          if (!transactionDepth && publicationPending) publishSession();
        }
      };
      const publishSession = () => {
        if (transactionDepth) {
          publicationPending = true;
          return;
        }
        publicationPending = false;
        if (snapshot.status !== "open") {
          for (const listener of listeners) listener();
          return;
        }
        transactionDepth++;
        try {
          do {
            publicationPending = false;
            const state = swipe?.getSnapshot() ?? snapshot.mainSwipe;
            syncSlideshow();
            const coordinates = swipe?.coordinates() ?? [state.coordinate];
            const mainItems = coordinates.map((coordinate) => {
              const delta = coordinate - state.coordinate;
              const position = snapshot.totalCount
                ? ((((snapshot.position - 1 + delta) % snapshot.totalCount) +
                    snapshot.totalCount) %
                    snapshot.totalCount) +
                  1
                : 0;
              const image = collection.imageAt(position);
              const content = snapshot.media.mainImages.find(
                (item) => item.imageId === image?.id,
              );
              const declared = image?.visual_files?.[0];
              const url =
                delta === 0 ? snapshot.media.url : (content?.url ?? null);
              const dimensions =
                delta === 0
                  ? snapshot.media.dimensions
                  : declared && declared.width > 0 && declared.height > 0
                    ? declared
                    : (content ?? null);
              const pose = !url
                ? null
                : delta === 0 && snapshot.view.zoom !== null
                  ? {
                      zoom: snapshot.view.zoom,
                      rotation: snapshot.view.rotation,
                      offset: snapshot.view.offset,
                    }
                  : (outgoingPoses.get(coordinate) ??
                    view.selectionPose({
                      canvas: snapshot.canvas,
                      media: {
                        ...snapshot.media,
                        dimensions,
                        imageOperationsEnabled:
                          dimensions !== null &&
                          declared !== undefined &&
                          (declared.__typename !== "VideoFile" ||
                            declared.video_codec === "gif"),
                      },
                    }));
              return {
                coordinate,
                position,
                imageId: image?.id ?? null,
                title: image?.title ?? null,
                url,
                fallbackUrl:
                  delta === 0
                    ? snapshot.media.fallbackUrl
                    : content?.fallbackUrl,
                pose: pose && dimensions ? { ...pose, ...dimensions } : null,
              };
            });
            for (const coordinate of outgoingPoses.keys())
              if (!state.active || !coordinates.includes(coordinate))
                outgoingPoses.delete(coordinate);
            snapshot = Object.freeze({
              ...snapshot,
              mainSwipe: Object.freeze({
                ...state,
                items: Object.freeze(mainItems),
              }),
              filmstrip: filmstrip.update(
                snapshot.position,
                snapshot.totalCount,
                snapshot.canvas?.width ?? 0,
                (browser.viewport?.().width ?? 0) >= 1024,
                snapshot.controlsVisible &&
                  snapshot.status === "open" &&
                  ((browser.viewport?.().width ?? 0) >= 1024 ||
                    !snapshot.information.visible),
                collection.imageAt,
                animateFilmstrip,
                snapshot.media.dimensions,
              ),
            });
            collection.setVisiblePositions(
              snapshot.filmstrip.items
                .filter(
                  (item) =>
                    snapshot.filmstrip.visible &&
                    item.x < (snapshot.canvas?.width ?? 0) &&
                    item.x + item.width > 0,
                )
                .map((item) => item.position),
            );
          } while (publicationPending && snapshot.status === "open");
        } finally {
          transactionDepth--;
          animateFilmstrip = true;
        }
        for (const listener of listeners) listener();
      };
      let selectionChanged = false;
      let notifiedMedia = snapshot.media;
      const onMedia = () => {
        if (snapshot.status !== "open") return;
        const previous = notifiedMedia;
        snapshot = Object.freeze({ ...snapshot, media: media.getSnapshot() });
        const next = snapshot.media;
        notifiedMedia = next;
        const geometryChanged =
          selectionChanged ||
          previous.imageOperationsEnabled !== next.imageOperationsEnabled ||
          previous.dimensions?.width !== next.dimensions?.width ||
          previous.dimensions?.height !== next.dimensions?.height;
        if (geometryChanged) {
          snapshot = Object.freeze({
            ...snapshot,
            view: view.update(
              snapshot,
              selectionChanged ? "selection" : "media",
            ),
          });
          presentImage();
        }
        selectionChanged = false;
        const mainChanged =
          geometryChanged ||
          previous.url !== next.url ||
          previous.fallbackUrl !== next.fallbackUrl ||
          snapshot.mainSwipe.items.some((item) => {
            const before = previous.mainImages.find(
              (entry) => entry.imageId === item.imageId,
            );
            const after = next.mainImages.find(
              (entry) => entry.imageId === item.imageId,
            );
            return (
              before?.url !== after?.url ||
              before?.fallbackUrl !== after?.fallbackUrl ||
              before?.width !== after?.width ||
              before?.height !== after?.height
            );
          });
        if (mainChanged || transactionDepth || syncSlideshow())
          publishSession();
        else for (const listener of listeners) listener();
      };
      const unsubscribeMedia = media.subscribe(onMedia);
      const unsubscribeCollection = collection.subscribe(() =>
        transaction(() => {
          if (snapshot.status !== "open") return;
          const next = collection.getSnapshot();
          if (
            (snapshot.refreshing && !next.refreshing) ||
            next.collectionVersion !== snapshot.collectionVersion
          ) {
            input.interrupt();
            filmstripInput.discard();
            media.stopVideo();
            slideshow.resetRound();
          }
          selectionChanged = next.image?.id !== snapshot.image?.id;
          snapshot = Object.freeze({
            ...snapshot,
            ...next,
            ratingEditable:
              writes.enabled && !next.refreshing && next.totalCountKnown,
            oCountEditable:
              writes.oCountEnabled && !next.refreshing && next.totalCountKnown,
            ratingWrite: writes.getSnapshot(next.image?.id),
            oCountWrite: writes.getSnapshot(next.image?.id, "o_counter"),
          });
          if (!next.refreshing) media.setDemand(collection.getMediaDemand());
          publishSession();
        }),
      );
      let writeRevision = 0;
      const unsubscribeWrites = writes.subscribe(
        (_id, fields, committedField) => {
          if (snapshot.status !== "open") return;
          if (fields) collection.acceptMetadata(fields);
          if (
            committedField &&
            writeChangesBrowsingSet(snapshot.entry, committedField)
          ) {
            collection.refresh(snapshot.entry, `write:${++writeRevision}`);
          }
          snapshot = Object.freeze({
            ...snapshot,
            ratingWrite: writes.getSnapshot(snapshot.image?.id),
            oCountWrite: writes.getSnapshot(snapshot.image?.id, "o_counter"),
            resources: Object.freeze({
              ...snapshot.resources,
              metadataVersions: writes.versionCount(),
            }),
          });
          publishSession();
        },
      );
      let release: (reason: CloseReason) => void | Promise<void> = () => {};
      let releaseVisibility = () => {};
      const exitAbort = new AbortController();
      let finish: (() => void) | undefined;
      let resolveClosed: () => void = () => {};
      const closed = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });
      swipe = createMainSwipe({
        boundary: browser.motion,
        display: {
          render(position) {
            swipeTarget?.render(position);
          },
          animate(spring, done) {
            if (!swipeTarget?.animate)
              throw new Error("Main swipe animations are unavailable.");
            const main = swipeTarget.animate(spring, done);
            try {
              const filmSpring = {
                ...spring,
                low: spring.low - swipeOrigin,
                high: spring.high - swipeOrigin,
              };
              const film = snapshot.filmstrip.visible
                ? filmstrip.animateShared(filmSpring, () => {})
                : null;
              filmstripNative = film !== null;
              film?.onFailure?.(() => {
                filmstripNative = false;
                filmstrip.presentShared(
                  spring.sample(main.currentTime()).position - swipeOrigin,
                );
              });
              return {
                currentTime: main.currentTime,
                cancel() {
                  main.cancel();
                  film?.cancel();
                  filmstripNative = false;
                },
              };
            } catch (error) {
              main.cancel();
              throw error;
            }
          },
        },
        observed(position, windowChanged) {
          if (!filmstripNative || windowChanged)
            filmstrip.presentShared(position - swipeOrigin);
        },
        begin() {
          swipeOrigin = snapshot.mainSwipe.coordinate;
          filmstrip.beginShared(snapshot.position, snapshot.totalCount);
        },
        commit(direction) {
          if (
            direction > 0
              ? snapshot.position === snapshot.totalCount
              : snapshot.position === 1
          )
            slideshow.stop();
          const previous = snapshot.mainSwipe.items.find(
            (item) => item.coordinate === snapshot.mainSwipe.coordinate,
          );
          if (previous?.pose)
            outgoingPoses.set(previous.coordinate, previous.pose);
          collection.select({
            type: direction > 0 ? "next" : "previous",
            source: "button",
          });
          filmstrip.retargetShared(
            snapshot.position,
            snapshot.totalCount,
            direction,
          );
        },
        end() {
          filmstrip.endShared();
          animateFilmstrip = false;
        },
        changed() {
          publishSession();
          if (!publicationPending) animateFilmstrip = true;
        },
      });
      const information = createInformationMotion({
        boundary: browser.motion,
        open: snapshot.informationOpen,
        changed() {
          const state = information.snapshot();
          snapshot = Object.freeze({
            ...snapshot,
            informationOpen: state.open,
            information: {
              ...state,
              visible:
                (browser.viewport?.().width ?? 0) >= 1024
                  ? state.open
                  : state.visible,
            },
          });
          collection.requireMetadata(state.open || state.visible);
          publishSession();
        },
      });
      const informationHeight = () => {
        const height =
          browser.viewport?.().height ?? snapshot.canvas?.height ?? 0;
        return Math.max(1, Math.min(height, Math.max(height * 0.4, 420)));
      };
      const pullDownHeight = () =>
        Math.max(
          1,
          browser.viewport?.().height ?? snapshot.canvas?.height ?? 0,
        );
      const pullDown = createPullDown({
        boundary: browser.motion,
        height: pullDownHeight,
        width: () => snapshot.canvas?.width ?? 0,
        commit: () => session.close("pull-down"),
      });
      const input = createImageInput({
        boundary: browser.motion,
        settle: () => imageMotion.settle(),
        swipe,
        pullDown: {
          busy: () => pullDown.busy(),
          height: pullDownHeight,
          begin: () => pullDown.begin(),
          move: (delta, velocity) => pullDown.move(delta, velocity),
          release: (velocity) => pullDown.release(velocity),
          interrupt: () => pullDown.interrupt(),
        },
        information: {
          eligible: () => view.gestureEligibility(snapshot).vertical,
          height: informationHeight,
          begin: () => information.begin(),
          move: (delta, velocity) => information.move(delta, velocity),
          release: (velocity) => information.release(velocity),
          interrupt: () => information.interrupt(),
        },
        edges: () => {
          const edges = view.gestureEligibility(snapshot);
          return {
            width: edges.width,
            previous:
              !snapshot.refreshing &&
              snapshot.totalCountKnown &&
              snapshot.totalCount > 1 &&
              edges.previous,
            next:
              !snapshot.refreshing &&
              snapshot.totalCountKnown &&
              snapshot.totalCount > 1 &&
              edges.next,
          };
        },
        pose: () =>
          snapshot.view.zoom === null
            ? null
            : {
                zoom: snapshot.view.zoom,
                rotation: snapshot.view.rotation,
                offset: snapshot.view.offset,
              },
        pinch: (from, zoom, anchor, translation) => {
          clearTimeout(feedbackTimer);
          view.pinch(snapshot, from, zoom, anchor, translation);
          snapshot = Object.freeze({ ...snapshot, view: view.getSnapshot() });
        },
        pan: (offset) => {
          view.pan(snapshot, offset);
          snapshot = Object.freeze({ ...snapshot, view: view.getSnapshot() });
        },
        present: () => presentImage(),
        publish: publishSession,
        wheel: (event) => {
          if (!Number.isFinite(event.deltaY)) return "invalid";
          if (!event.deltaY) return "ignored";
          return session.dispatch({
            type: event.deltaY < 0 ? "zoom-in" : "zoom-out",
            source: "wheel",
            anchor: event,
          });
        },
        doubleTap: (anchor) => {
          session.dispatch({ type: "double-zoom", source: "pointer", anchor });
        },
        singleTap: () => {
          if (snapshot.status !== "open") return;
          const mobile = (browser.viewport?.().width ?? 0) < 1024;
          if (mobile && snapshot.information.visible) {
            information.set(false);
            return;
          }
          snapshot = Object.freeze({
            ...snapshot,
            controlsVisible: !snapshot.controlsVisible,
          });
          publishSession();
        },
      });
      const filmstripInput = createFilmstripInput({
        boundary: browser.motion,
        stride: () => snapshot.filmstrip.height * 0.75 + snapshot.filmstrip.gap,
        beginTouch: () => {
          slideshow.stop();
          return filmstrip.beginTouch((position) =>
            collection.select({ type: "jump", position, source: "position" }),
          );
        },
        holdTouch: () => filmstrip.holdTouch(),
        dragTouch: (coordinate) => filmstrip.dragTouch(coordinate),
        endTouch: (immediate) => filmstrip.endTouch(immediate),
        releaseTouch: (velocity, done) =>
          filmstrip.releaseTouch(velocity, done),
        width: () => snapshot.canvas?.width ?? 0,
        pauseOriginals: (paused) => {
          media.setFilmstripActive(paused);
          media.setOriginalsPaused(paused);
        },
        select: (direction, steps) => {
          animateFilmstrip =
            animateFilmstrip &&
            (direction === "next"
              ? steps <= snapshot.totalCount - snapshot.position
              : steps < snapshot.position);
          collection.select({ type: direction, source: "wheel", steps });
          if (!publicationPending) animateFilmstrip = true;
        },
      });
      interactionBusy = () =>
        input.busy() || information.handling() || filmstripInput.active();
      const unsubscribeWheel = browser.motion?.subscribeInterruption?.(() =>
        filmstripInput.discard(true),
      );
      const session: ViewerSession = {
        attachVideoDisplay: media.attachVideoDisplay,
        handleFilmstripInput: (event) =>
          transaction<ReturnType<ViewerSession["handleFilmstripInput"]>>(() => {
            if (
              snapshot.status !== "open" ||
              snapshot.refreshing ||
              !snapshot.totalCountKnown ||
              !snapshot.filmstrip.visible ||
              !input.allowCommand() ||
              information.handling()
            ) {
              filmstripInput.discard();
              return "ignored";
            }
            const result = filmstripInput.handle(event);
            if (result === "accepted" && event.type === "wheel")
              slideshow.stop();
            if (syncSlideshow()) publishSession();
            return result;
          }),
        handleInformationInput: (event) => {
          if (
            snapshot.status !== "open" ||
            (browser.viewport?.().width ?? 0) >= 1024
          )
            return "ignored";
          if (
            event.type === "pointerdown" &&
            (!input.allowCommand() || information.handling())
          )
            return "ignored";
          const result = information.handle(event, informationHeight());
          if (syncSlideshow()) publishSession();
          return result;
        },
        handleInput: (event) => {
          if (
            (filmstripInput.active() || information.handling()) &&
            event.type !== "interrupt"
          )
            return "ignored";
          filmstripInput.discard(event.type === "interrupt");
          if (
            snapshot.status !== "open" ||
            (snapshot.media.video.active &&
              event.type !== "consume" &&
              event.type !== "interrupt")
          )
            return "ignored";
          const result = input.handle(event);
          if (syncSlideshow()) publishSession();
          return result;
        },
        getSnapshot: () => {
          // Diagnostic reads remain current even while background presentation
          // is waiting for its frame. Notification comparisons use notifiedMedia.
          const currentMedia = media.getSnapshot();
          if (currentMedia !== snapshot.media)
            snapshot = Object.freeze({ ...snapshot, media: currentMedia });
          return snapshot;
        },
        attachInformationDisplay: (target) =>
          snapshot.status === "open" ? information.attach(target) : () => {},
        attachCloseDisplay: (target) =>
          snapshot.status === "open" ? pullDown.attach(target) : () => {},
        attachMainSwipeDisplay(target) {
          if (snapshot.status !== "open") return () => {};
          swipeTarget = target;
          target.render(snapshot.mainSwipe.coordinate);
          return () => {
            if (swipeTarget === target) swipeTarget = null;
          };
        },
        attachFullscreenTarget: (target) =>
          snapshot.status === "open" ? browserActions.attach(target) : () => {},
        whenClosed: () => closed,
        attachFilmstripDisplay: (target) =>
          snapshot.status === "open" ? filmstrip.attach(target) : () => {},
        attachImageDisplay: (target) =>
          snapshot.status === "open" ? imageMotion.attach(target) : () => {},
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        dispatch(command) {
          return transaction<ReturnType<ViewerSession["dispatch"]>>(() => {
            if (snapshot.status !== "open") return "ignored";
            if (
              (snapshot.refreshFailed ||
                snapshot.initialLoadFailed ||
                !snapshot.totalCountKnown) &&
              snapshot.dataStatus === "failed" &&
              ![
                "close",
                "retry-data",
                "measure-canvas",
                "set-visible-media",
                "set-originals-paused",
              ].includes(command.type)
            )
              return "ignored";
            if (
              (snapshot.refreshing || !snapshot.totalCountKnown) &&
              [
                "next",
                "previous",
                "jump",
                "select-filmstrip",
                "set-rating",
                "retry-o-count",
                "increment-o-count",
                "decrement-o-count",
                "reset-o-count",
                "play-video",
                "toggle-slideshow",
              ].includes(command.type)
            )
              return "ignored";
            if (
              ["play-video", "retry-media", "retry-data"].includes(
                command.type,
              ) &&
              !input.allowActivation()
            )
              return "ignored";
            if (command.type === "set-visible-media")
              return media.setVisibleMedia(command.imageIds);
            if (command.type === "set-originals-paused")
              return media.setOriginalsPaused(command.paused);
            if (command.type === "select-filmstrip") {
              if (
                !Number.isSafeInteger(command.position) ||
                command.position < 1 ||
                command.position > snapshot.totalCount
              )
                return "invalid";
              if (command.position === snapshot.position) return "ignored";
            }
            if (
              command.type !== "close" &&
              command.type !== "measure-canvas" &&
              (!input.allowCommand() ||
                filmstripInput.active() ||
                information.handling())
            )
              return "ignored";
            filmstripInput.discard();
            if (command.type === "toggle-slideshow") {
              if (!snapshot.slideshow.playing && snapshot.totalCount > 1)
                media.stopVideo();
              const result = slideshow.toggle();
              publishSession();
              return result;
            }
            if (command.type === "set-slideshow-delay") {
              const result = slideshow.setDelay(command.value);
              if (result === "accepted") savePreferences();
              publishSession();
              return result;
            }
            if (command.type === "toggle-slideshow-loop") {
              slideshow.toggleLoop();
              savePreferences();
              publishSession();
              return "accepted";
            }
            if (command.type === "toggle-slideshow-random") {
              slideshow.toggleRandom();
              savePreferences();
              publishSession();
              return "accepted";
            }
            if (command.type === "play-video") {
              const result = media.playVideo();
              if (result === "accepted") {
                slideshow.stop();
                publishSession();
              }
              return result;
            }
            if (command.type === "stop-video") return media.stopVideo();
            if (command.type === "download-original") {
              const file = snapshot.image?.visual_files?.[0];
              const url = snapshot.image?.paths.image;
              return browserActions.download(
                file && url
                  ? {
                      url,
                      filename:
                        file.basename || file.path?.split(/[\\/]/).pop() || "",
                    }
                  : null,
              );
            }
            if (command.type === "dismiss-browser-error") {
              browserActions.dismissError();
              return "accepted";
            }
            if (command.type === "toggle-fullscreen")
              return browserActions.toggle();
            if (command.type === "retry-o-count") {
              return snapshot.image && writes.retryOCount(snapshot.image.id)
                ? "accepted"
                : "ignored";
            }
            if (
              command.type === "increment-o-count" ||
              command.type === "decrement-o-count" ||
              command.type === "reset-o-count"
            ) {
              const image = snapshot.image;
              if (
                !image ||
                !writes.oCountEnabled ||
                image.o_counter == null ||
                !writes.canSubmitOCount(image.id)
              )
                return "ignored";
              if (command.type !== "increment-o-count" && image.o_counter === 0)
                return "ignored";
              writes.submitOCount(
                image,
                command.type === "increment-o-count"
                  ? "increment"
                  : command.type === "decrement-o-count"
                    ? "decrement"
                    : "reset",
              );
              return "accepted";
            }
            if (command.type === "set-rating") {
              const image = snapshot.image;
              if (!image || !writes.enabled || image.rating100 === undefined)
                return "ignored";
              if (
                command.value !== "" &&
                (!/^\d+(?:\.\d{1,2})?$/.test(command.value) ||
                  Number(command.value) > (command.system === "stars" ? 5 : 10))
              )
                return "invalid";
              const rating100 =
                command.value === ""
                  ? null
                  : Math.round(
                      Number(command.value) *
                        (command.system === "stars" ? 20 : 10),
                    );
              if (
                rating100 !== null &&
                (!Number.isFinite(rating100) ||
                  rating100 < 1 ||
                  rating100 > 100)
              )
                return "invalid";
              writes.submit(image, rating100);
              return "accepted";
            }
            if (isImageViewCommand(command)) {
              const result = view.dispatch(command, snapshot);
              if (result === "accepted") {
                if (command.type !== "toggle-zoom-lock") slideshow.restart();
                snapshot = Object.freeze({
                  ...snapshot,
                  view: view.getSnapshot(),
                });
                presentImage(
                  command.type !== "toggle-zoom-lock",
                  command.type === "set-rotation",
                );
                clearTimeout(feedbackTimer);
                feedbackTimer = setTimeout(() => {
                  if (snapshot.status !== "open") return;
                  snapshot = Object.freeze({
                    ...snapshot,
                    view: view.clearFeedback(),
                  });
                  publishSession();
                }, 1500);
                publishSession();
              }
              return result;
            }
            if (command.type === "toggle-extension") {
              extensionPreference = !snapshot.extensionOpen;
              snapshot = Object.freeze({
                ...snapshot,
                extensionOpen: extensionPreference,
              });
              savePreferences();
              publishSession();
              return "accepted";
            }
            if (command.type === "retry-media")
              return media.retry(command.target);
            if (command.type === "measure-canvas") {
              if (
                ![command.width, command.height].every(
                  (value) => Number.isFinite(value) && value >= 0,
                )
              )
                return "invalid";
              const extensionOpen =
                extensionPreference ??
                (browser.viewport?.().width ?? 0) >= 1024;
              if (
                snapshot.canvas?.width === command.width &&
                snapshot.canvas.height === command.height &&
                snapshot.extensionOpen === extensionOpen
              )
                return "ignored";
              const continueImageMotion = imageMotion.busy();
              input.interrupt({ settleImageMotion: !continueImageMotion });
              snapshot = Object.freeze({
                ...snapshot,
                extensionOpen,
                canvas: Object.freeze({
                  width: command.width,
                  height: command.height,
                }),
              });
              snapshot = Object.freeze({
                ...snapshot,
                view: view.update(snapshot, "geometry"),
              });
              presentImage(continueImageMotion);
              publishSession();
              return "accepted";
            }
            if (command.type === "toggle-information") {
              information.set(!snapshot.informationOpen);
              return "accepted";
            }
            if (command.type === "select-filmstrip") {
              slideshow.stop();
              return collection.select({
                type: "jump",
                position: command.position,
                source: "position",
              });
            }
            if (command.type !== "close") {
              const stopSlideshow =
                command.type === "jump" ||
                (command.type === "next" &&
                  snapshot.position === snapshot.totalCount) ||
                (command.type === "previous" && snapshot.position === 1);
              animateFilmstrip = animateFilmstrip && !stopSlideshow;
              const result = collection.select(command);
              if (!publicationPending) animateFilmstrip = true;
              if (result === "accepted" && stopSlideshow) {
                slideshow.stop();
                publishSession();
              }
              return result;
            }
            session.close(command.source === "button" ? "button" : "escape");
            return "accepted";
          });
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
          slideshow.stop();
          settlingSession = session;
          unsubscribeMedia();
          unsubscribeCollection();
          unsubscribeWrites();
          unsubscribeWheel?.();
          releaseVisibility();
          filmstripInput.dispose();
          input.dispose();
          information.dispose();
          swipe?.dispose();
          swipeTarget = null;
          imageMotion.dispose();
          filmstrip.dispose();
          const browserCompletion = browserActions.stop();
          clearTimeout(feedbackTimer);
          media.stop(
            !immediate && (reason === "pull-down" || pullDown.hasDisplay())
              ? {
                  mainImageIds: snapshot.mainSwipe.items.flatMap((item) =>
                    item.imageId ? [item.imageId] : [],
                  ),
                  thumbnailIds: snapshot.filmstrip.visible
                    ? snapshot.filmstrip.items.flatMap((item) =>
                        item.imageId ? [item.imageId] : [],
                      )
                    : [],
                }
              : undefined,
          );
          collection.stop();
          snapshot = Object.freeze({
            ...snapshot,
            ...collection.getSnapshot(),
            status: "closing",
            slideshow: slideshow.getSnapshot(),
            mainSwipe: Object.freeze({
              ...snapshot.mainSwipe,
              active: false,
              settling: false,
            }),
            media: media.getSnapshot(),
          });
          if (immediate) pending = null;
          const drain = () => {
            settling = false;
            settlingSession = null;
            const next = pending;
            pending = null;
            if (next) controller.open(next.entry, next.imageId);
            resolveClosed();
          };
          finish = () => {
            if (snapshot.status === "closed") return;
            pullDown.dispose();
            media.dispose();
            collection.dispose();
            snapshot = Object.freeze({
              ...snapshot,
              ...collection.getSnapshot(),
              status: "closed",
              media: media.getSnapshot(),
              mainSwipe: Object.freeze({
                ...snapshot.mainSwipe,
                items: Object.freeze([]),
              }),
              filmstrip: filmstrip.getSnapshot(),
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
            if (completion || browserCompletion)
              void Promise.allSettled([completion, browserCompletion]).then(
                drain,
              );
            else drain();
          };
          for (const listener of listeners) listener();
          if (snapshot.status === "closed") return;
          if (!immediate && (reason === "pull-down" || pullDown.hasDisplay())) {
            pullDown.exit(finish);
          } else if (!immediate && lifecycle.exit) {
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
      refreshers.set(session, collection.refresh.bind(collection));
      active = session;
      releaseVisibility =
        browser.visibility?.subscribe(() => publishSession()) ?? (() => {});
      try {
        release = browser.acquire(session);
      } catch {
        session.close("error");
        return { status: "invalid" };
      }
      media.setDemand(collection.getMediaDemand());
      collection.requireMetadata(snapshot.informationOpen);
      collection.start();
      publish();
      return { status: "accepted", session };
    },
  };
  return controller;
}
