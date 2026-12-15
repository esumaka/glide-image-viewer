import IconArrowRight from "@tabler/icons-react/dist/esm/icons/IconArrowRight.mjs";
import IconChevronDown from "@tabler/icons-react/dist/esm/icons/IconChevronDown.mjs";
import IconChevronLeft from "@tabler/icons-react/dist/esm/icons/IconChevronLeft.mjs";
import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconInfoCircle from "@tabler/icons-react/dist/esm/icons/IconInfoCircle.mjs";
import IconPlayerPlay from "@tabler/icons-react/dist/esm/icons/IconPlayerPlay.mjs";
import IconX from "@tabler/icons-react/dist/esm/icons/IconX.mjs";
import type { ReactNode } from "react";
import placeholderSvg from "../../assets/placeholder-main.svg?raw";
import { createBrowserActionDialog } from "../../ui/browser-action-dialog";
import { createFilmstripUI } from "../../ui/filmstrip";
import {
  createImageControls,
  imageViewFeedback,
} from "../../ui/image-controls";
import { createInformationPanel } from "../../ui/information-panel";
import { messagesFor } from "../../ui/messages";
import { createPresentationSnapshot } from "../../ui/session-snapshot";
import { browsingIdentity } from "../../viewer/entry";
import type { MetadataWriteBoundary } from "../../viewer/metadata-writes";
import type { EntrySnapshot } from "../../viewer/model";
import {
  type BrowserLease,
  createViewerController,
  type ViewerSession,
} from "../../viewer/session";
import { createBrowserFullscreenTarget } from "../browser/capabilities";
import { createBrowserCloseDisplay } from "../browser/close";
import { bindCanvasInput } from "../browser/image-input";
import { createBrowserImageDisplayTarget } from "../browser/image-motion";
import { createBrowserMainSwipeDisplay } from "../browser/main-swipe";
import {
  createEntryCoordinator,
  type EntryCoordinator,
  type EntryLifetime,
  seedFromEntry,
} from "./entry-coordinator";
import { installGalleryDetailEntries } from "./gallery-detail-entries";
import { installGalleryEntries } from "./gallery-entries";
import type {
  FilteredListProps,
  HostFilterModel,
  HostNext,
  ImageCardProps,
  ImageListProps,
  StashPluginApi,
} from "./types";
import { createHostMetadataBoundary } from "./writes";

const installation = Symbol.for("glide-image-viewer.installation");
const placeholderUrl = `data:image/svg+xml,${encodeURIComponent(placeholderSvg)}`;
type Controller = ReturnType<typeof createViewerController>;
type InstalledApi = StashPluginApi & { [installation]?: Controller };

interface ListScope {
  readonly listId: string;
  readonly lifetime: EntryLifetime;
  readonly kind: EntrySnapshot["kind"] | null;
  readonly source: EntrySnapshot["source"] | null;
  readonly descriptor: ImageListProps | null;
  readonly variables: EntrySnapshot["variables"] | null;
  readonly observed: {
    current: {
      query: string;
      count: number | null;
      pages: Map<string, string>;
      revision: number;
    } | null;
  };
}

function sourceKey(filter: HostFilterModel): string | null {
  try {
    return JSON.stringify({
      page: filter.currentPage,
      perPage: filter.itemsPerPage,
      q: filter.searchTerm,
      sort: filter.sortBy,
      direction: filter.sortDirection,
      seed: filter.randomSeed,
      criteria: filter.makeFilter(),
    });
  } catch {
    return null;
  }
}

function queryVariables(
  filter: HostFilterModel,
): EntrySnapshot["variables"] | null {
  try {
    return JSON.parse(
      JSON.stringify({
        filter: filter.makeFindFilter(),
        image_filter: filter.makeFilter(),
      }),
    ) as EntrySnapshot["variables"];
  } catch {
    return null;
  }
}

function nextInChain(second: unknown, third?: HostNext): HostNext {
  const next = typeof second === "function" ? second : third;
  if (typeof next !== "function")
    throw new Error("The Stash patch chain is unavailable.");
  return next as HostNext;
}

function entryKind(view?: string): EntrySnapshot["kind"] | null {
  if (view === "images") return "images";
  if (view === "gallery_images") return "gallery";
  if (view === "performer_images") return "performer";
  if (view === "studio_images") return "studio";
  if (view === "tag_images") return "tag";
  if (view === "gallery_add_images") return "gallery_add";
  return null;
}

export function installImageViewer(
  api: StashPluginApi,
  browser: BrowserLease,
): Controller {
  const installed = api as InstalledApi;
  if (installed[installation]) return installed[installation];
  const React = api.React;
  let notifyFailure: MetadataWriteBoundary["failure"] = () => {};
  const controller = createViewerController({
    ...browser,
    metadata:
      browser.metadata ??
      createHostMetadataBoundary(api, (image, recovered, field) =>
        notifyFailure(image, recovered, field),
      ),
  });
  const entries: EntryCoordinator = createEntryCoordinator({
    getCurrentEntry: () => controller.getSession()?.getSnapshot().entry ?? null,
    open: (entry, imageId) => controller.open(entry, imageId),
    refresh: (entry, changeKey) => controller.refresh(entry, changeKey),
    closeEntry: (listId) => controller.closeEntry(listId),
  });
  const imageListAdapter = entries.registerAdapter<{
    readonly entry: EntrySnapshot;
    readonly imageId: string;
    readonly intent: NonNullable<EntrySnapshot["intent"]>;
    readonly lifetime?: EntryLifetime;
    readonly fallback: () => void;
  }>({
    toSeed: ({ entry, imageId, intent, lifetime }) => ({
      ...seedFromEntry(entry, imageId, lifetime),
      intent,
    }),
    fallback: (event) => event.fallback(),
  });
  installed[installation] = controller;
  const InformationPanel = createInformationPanel(api);
  const ImageControls = createImageControls(api);
  const Filmstrip = createFilmstripUI(React);
  const BrowserActionDialog = createBrowserActionDialog(api);
  const Scope = React.createContext<ListScope | null>(null);
  const Entry = React.createContext<EntrySnapshot | null>(null);
  const CommonOwner = React.createContext(false);
  const EntitySource = React.createContext<Omit<
    NonNullable<EntrySnapshot["source"]>,
    "scopeId"
  > | null>(null);
  let nextListId = 0;

  class ViewerBoundary extends React.Component<
    { readonly session: ViewerSession; readonly children: ReactNode },
    { readonly failed: boolean }
  > {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    componentDidCatch() {
      this.props.session.close("error");
    }
    render() {
      return this.state.failed ? null : this.props.children;
    }
  }

  function findList(node: ReactNode): ImageListProps | null {
    const matches: ImageListProps[] = [];
    function visit(child: ReactNode): void {
      React.Children.forEach(child, (item) => {
        if (!React.isValidElement<{ children?: ReactNode }>(item)) return;
        if (item.type === api.components?.ImageList)
          matches.push(item.props as unknown as ImageListProps);
        else visit(item.props.children);
      });
    }
    visit(node);
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }

  function FilteredEntry({
    props,
    next,
    second,
  }: {
    props: FilteredListProps;
    next: HostNext;
    second: unknown;
  }) {
    const entity = React.useContext(EntitySource);
    const listId = React.useMemo(
      () => `glide-list-${++nextListId}`,
      [props.view, entity?.kind, entity?.entityId],
    );
    const source =
      entity?.kind === "gallery_add_images" &&
      (!props.view || props.view === "images")
        ? { ...entity, scopeId: listId }
        : props.view === "images"
          ? { scopeId: listId, kind: "images" as const }
          : entity && entity.kind === props.view
            ? { ...entity, scopeId: listId }
            : null;
    const commonOwner = React.useContext(CommonOwner);
    const observed = React.useMemo<ListScope["observed"]>(
      () => ({ current: null }),
      [listId],
    );
    const lifetime = React.useMemo(() => entries.register(listId), [listId]);
    React.useEffect(() => {
      lifetime.activate();
      return lifetime.close;
    }, [listId, lifetime]);
    const captured = React.useRef<{
      ordinal: number;
      model: HostFilterModel;
      source: string | null;
      hook: NonNullable<FilteredListProps["filterHook"]>;
    } | null>(null);
    const pendingQuery = React.useRef<{
      source: string | null;
      hook: NonNullable<FilteredListProps["filterHook"]>;
      variables: EntrySnapshot["variables"] | null;
      ambiguous: boolean;
    } | null>(null);
    const models = React.useRef(
      new WeakMap<
        HostFilterModel,
        WeakMap<
          NonNullable<FilteredListProps["filterHook"]>,
          EntrySnapshot["variables"]
        >
      >(),
    );
    const filterHook = React.useMemo(() => {
      const original = props.filterHook;
      if (!original) return undefined;
      return (filter: HostFilterModel) => {
        const source = sourceKey(filter);
        const model = original(filter);
        captured.current = {
          ordinal: (captured.current?.ordinal ?? 0) + 1,
          model,
          source,
          hook: original,
        };
        return model;
      };
    }, [props.filterHook]);
    const previousOrdinal = captured.current?.ordinal;
    // Observe the host's actual hook invocation; do not recompute effective filters.
    const content = next({ ...props, filterHook }, second);
    const descriptor = findList(content);
    const changed =
      captured.current && previousOrdinal !== captured.current.ordinal;
    if (changed && captured.current) {
      const variables = queryVariables(captured.current.model);
      const previous = pendingQuery.current;
      const sameSource =
        previous?.source === captured.current.source &&
        previous?.hook === captured.current.hook;
      pendingQuery.current = {
        source: captured.current.source,
        hook: captured.current.hook,
        variables,
        ambiguous:
          !!sameSource &&
          (previous.ambiguous ||
            JSON.stringify(previous.variables) !== JSON.stringify(variables)),
      };
    }
    let variables: EntrySnapshot["variables"] | null = null;
    if (descriptor) {
      const known = models.current.get(descriptor.filter);
      const candidate = pendingQuery.current;
      const matchesCandidate =
        candidate?.source != null &&
        candidate.source === sourceKey(descriptor.filter) &&
        candidate.hook === props.filterHook;
      // Sidebar initialization can temporarily hide a list after its query ran.
      // A single matching candidate bridges that gap; ambiguity always falls back.
      variables = !props.filterHook
        ? queryVariables(descriptor.filter)
        : changed && matchesCandidate
          ? candidate.variables
          : (known?.get(props.filterHook) ??
            (matchesCandidate && !candidate.ambiguous
              ? candidate.variables
              : null));
      if (variables && props.filterHook) {
        const byHook = known ?? new WeakMap();
        byHook.set(props.filterHook, variables);
        models.current.set(descriptor.filter, byHook);
        pendingQuery.current = null;
      }
    }
    if (source && source.kind !== "images") {
      const field =
        source.kind === "gallery_images" || source.kind === "gallery_add_images"
          ? "galleries"
          : source.kind === "studio_images"
            ? "studios"
            : source.kind === "tag_images"
              ? "tags"
              : "performers";
      const constraint = variables?.image_filter[field];
      const scoped =
        constraint &&
        typeof constraint === "object" &&
        !Array.isArray(constraint)
          ? (constraint as {
              readonly modifier?: unknown;
              readonly value?: unknown;
            })
          : null;
      if (
        scoped?.modifier !==
          (source.kind === "studio_images"
            ? "INCLUDES"
            : source.kind === "gallery_add_images"
              ? "EXCLUDES"
              : "INCLUDES_ALL") ||
        !Array.isArray(scoped.value) ||
        !scoped.value.includes(source.entityId)
      )
        variables = null;
    }
    return (
      <Scope.Provider
        value={{
          listId,
          lifetime,
          kind: entryKind(source?.kind ?? props.view),
          source,
          descriptor,
          variables,
          observed,
        }}
      >
        {content}
        {commonOwner ? null : <ViewerOwner listId={listId} />}
      </Scope.Provider>
    );
  }

  function useNotifications() {
    const { locale } = api.libraries.Intl.useIntl();
    const toast = api.hooks.useToast();
    const showToast = toast.toast;
    notifyFailure = (image, recovered, field) => {
      const { viewer } = messagesFor(locale);
      showToast({
        content: (field === "o_counter"
          ? recovered
            ? viewer.oCount.saveFailed
            : viewer.oCount.recoveryFailed
          : recovered
            ? viewer.rating.saveFailed
            : viewer.rating.recoveryFailed
        ).replace("{image}", `${image.title || image.id} (#${image.id})`),
        variant: "danger",
        priority: 100,
        delay: 5000,
      });
    };
    return { locale, toast };
  }

  function ViewerOwner({ listId }: { listId?: string }) {
    useNotifications();
    const session = React.useSyncExternalStore(
      controller.subscribe,
      controller.getSession,
    );
    if (!session || (listId && session.getSnapshot().entry.listId !== listId))
      return null;
    return (
      <ViewerBoundary session={session}>
        <Viewer session={session} />
      </ViewerBoundary>
    );
  }

  function Viewer({ session }: { session: ViewerSession }) {
    const getPresentation = React.useMemo(
      () => createPresentationSnapshot(session, "viewer"),
      [session],
    );
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      getPresentation,
    );
    const { locale } = api.libraries.Intl.useIntl();
    const { common, viewer: messages } = messagesFor(locale);
    const viewer = React.useRef<HTMLDivElement>(null);
    const canvas = React.useRef<HTMLDivElement>(null);
    const videoHost = React.useRef<HTMLDivElement>(null);
    React.useLayoutEffect(() => {
      if (videoHost.current)
        return session.attachVideoDisplay(videoHost.current);
    }, [session]);
    React.useLayoutEffect(() => {
      if (viewer.current)
        return session.attachCloseDisplay(
          createBrowserCloseDisplay(
            viewer.current,
            () => browser.motion?.reducedMotion() ?? false,
          ),
        );
    }, [session]);
    React.useLayoutEffect(() => {
      if (viewer.current)
        return session.attachFullscreenTarget(
          createBrowserFullscreenTarget(viewer.current),
        );
    }, [session]);
    const imageDisplay = React.useRef<HTMLImageElement>(null);
    const imagePreview = React.useRef<HTMLImageElement>(null);
    const swipeDisplay = React.useMemo(createBrowserMainSwipeDisplay, [
      session,
    ]);
    React.useLayoutEffect(
      () => session.attachMainSwipeDisplay(swipeDisplay.display),
      [session, swipeDisplay],
    );
    React.useLayoutEffect(() => {
      swipeDisplay.configure(
        snapshot.canvas?.width ?? 0,
        snapshot.mainSwipe.coordinate,
      );
    }, [swipeDisplay, snapshot.canvas?.width, snapshot.mainSwipe.coordinate]);
    const empty = snapshot.dataStatus === "empty";
    const currentMainImage = snapshot.mainSwipe.items.find(
      (item) => item.coordinate === snapshot.mainSwipe.coordinate,
    );
    React.useLayoutEffect(() => {
      if (!canvas.current) return;
      return bindCanvasInput(canvas.current, session);
    }, [session]);
    React.useLayoutEffect(() => {
      if (empty || !imageDisplay.current) return;
      return session.attachImageDisplay(
        createBrowserImageDisplayTarget(
          imageDisplay.current,
          imagePreview.current,
        ),
      );
    }, [
      session,
      empty,
      snapshot.mainSwipe.coordinate,
      currentMainImage?.imageId,
      currentMainImage?.fallbackUrl,
    ]);
    React.useLayoutEffect(() => {
      const node = canvas.current;
      if (!node) return;
      const measure = () => {
        const rect = node.getBoundingClientRect();
        session.dispatch({
          type: "measure-canvas",
          source: "layout",
          width: rect.width,
          height: rect.height,
        });
      };
      measure();
      const observer =
        typeof ResizeObserver === "function"
          ? new ResizeObserver(measure)
          : undefined;
      observer?.observe(node);
      window.addEventListener("resize", measure);
      document.addEventListener("fullscreenchange", measure);
      return () => {
        observer?.disconnect();
        window.removeEventListener("resize", measure);
        document.removeEventListener("fullscreenchange", measure);
      };
    }, [session, snapshot.informationOpen]);
    const [jumpOpen, setJumpOpen] = React.useState(false);
    const [jumpValue, setJumpValue] = React.useState("");
    const jumpPanel = React.useRef<HTMLDivElement>(null);
    const jumpInput = React.useRef<HTMLInputElement>(null);
    React.useEffect(() => {
      if (!jumpOpen) return;
      jumpInput.current?.focus();
      jumpInput.current?.select();
      const dismiss = (event: PointerEvent) => {
        if (
          event.target instanceof Node &&
          !jumpPanel.current?.contains(event.target)
        )
          setJumpOpen(false);
      };
      document.addEventListener("pointerdown", dismiss);
      return () => document.removeEventListener("pointerdown", dismiss);
    }, [jumpOpen]);
    const indicator =
      imageViewFeedback(snapshot.view, messages) ??
      (snapshot.notice === "invalid-position"
        ? messages.navigation.invalidPosition.replace(
            "{total}",
            String(snapshot.totalCount),
          )
        : snapshot.notice === "list-changed"
          ? messages.navigation.listChanged
          : snapshot.notice === "wrap-start"
            ? messages.navigation.wrapStart
            : snapshot.notice === "wrap-end"
              ? messages.navigation.wrapEnd
              : null);
    const indicatorText = React.useRef("");
    if (indicator) indicatorText.current = indicator;
    const mediaIssues = (["thumbnail", "original"] as const).filter(
      (target) =>
        snapshot.media[target].status === "failed" ||
        snapshot.media[target].retrying,
    );
    const retries =
      mediaIssues.length === 2 ? ["failed" as const] : mediaIssues;
    const failedCollection =
      snapshot.refreshFailed ||
      snapshot.initialLoadFailed ||
      (!snapshot.totalCountKnown && snapshot.dataStatus === "failed");
    const showMedia =
      snapshot.dataStatus !== "empty" &&
      snapshot.dataStatus !== "unavailable" &&
      snapshot.media.kind !== "no-file" &&
      !failedCollection;
    if (snapshot.status === "closed") return null;
    return api.ReactDOM.createPortal(
      <div
        className={`glide-image-viewer${snapshot.informationOpen ? " glide-information-open" : ""}${snapshot.extensionOpen ? " glide-extension-open" : ""}${snapshot.controlsVisible ? "" : " glide-controls-hidden"}`}
        ref={viewer}
        role="dialog"
        aria-modal="true"
        aria-label={messages.title}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
        onKeyPress={(event) => event.stopPropagation()}
      >
        <div className="glide-viewer-backdrop" aria-hidden="true" />
        {snapshot.browserActions.error ? (
          <BrowserActionDialog
            session={session}
            error={snapshot.browserActions.error}
            locale={locale}
          />
        ) : null}
        {failedCollection ? null : (
          <InformationPanel
            session={session}
            snapshot={snapshot}
            locale={locale}
          />
        )}
        <div className="glide-viewer-main-area">
          <div className="glide-main-canvas" ref={canvas}>
            {snapshot.dataStatus === "empty" ? (
              <p className="glide-empty-message">{messages.navigation.empty}</p>
            ) : (
              snapshot.mainSwipe.items.map((item) => (
                <div
                  className="glide-main-page"
                  key={item.coordinate}
                  ref={(node) => swipeDisplay.register(item.coordinate, node)}
                  aria-hidden={
                    item.coordinate !== snapshot.mainSwipe.coordinate
                  }
                >
                  {item.fallbackUrl !== undefined ? (
                    <img
                      key={`preview-${item.imageId}`}
                      ref={
                        item.coordinate === snapshot.mainSwipe.coordinate
                          ? imagePreview
                          : (node) => {
                              if (node)
                                createBrowserImageDisplayTarget(node).render(
                                  item.pose,
                                );
                            }
                      }
                      className="glide-main-preview"
                      src={item.fallbackUrl ?? placeholderUrl}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                    />
                  ) : null}
                  <img
                    key={`image-${item.imageId}`}
                    decoding="async"
                    ref={
                      item.coordinate === snapshot.mainSwipe.coordinate
                        ? imageDisplay
                        : (node) => {
                            if (node)
                              createBrowserImageDisplayTarget(node).render(
                                item.pose,
                              );
                          }
                    }
                    className={`glide-main-media${item.url ? "" : " glide-placeholder"}`}
                    src={item.url ?? placeholderUrl}
                    alt={item.title || messages.loading.unavailable}
                    draggable={false}
                  />
                </div>
              ))
            )}
            <div
              className="glide-video-host"
              ref={videoHost}
              aria-busy={snapshot.media.video.status === "loading"}
              style={{
                bottom: snapshot.filmstrip.visible
                  ? `calc(${snapshot.filmstrip.height + snapshot.filmstrip.lift + snapshot.filmstrip.bottom + 12}px + env(safe-area-inset-bottom, 0px))`
                  : undefined,
              }}
            />
            <div
              className="glide-video-overlay"
              ref={swipeDisplay.overlay}
              style={{
                visibility: snapshot.mainSwipe.committed ? "hidden" : undefined,
              }}
            >
              {showMedia &&
              snapshot.media.kind === "video" &&
              snapshot.image?.paths.image &&
              snapshot.media.video.status === "idle" ? (
                <button
                  className="glide-video-play glide-nav-icon"
                  type="button"
                  aria-label={messages.video.play}
                  title={messages.video.play}
                  disabled={snapshot.status !== "open"}
                  onClick={() =>
                    session.dispatch({ type: "play-video", source: "button" })
                  }
                >
                  <IconPlayerPlay size={25} stroke={1.8} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <div
              className="glide-media-feedback"
              ref={swipeDisplay.feedback}
              style={{
                visibility: snapshot.mainSwipe.committed ? "hidden" : undefined,
              }}
              data-image-id={snapshot.image?.id}
              aria-live="polite"
            >
              {snapshot.dataStatus === "failed" || snapshot.dataRetrying ? (
                <button
                  className="glide-media-message glide-retry-message"
                  type="button"
                  disabled={snapshot.dataRetrying || snapshot.status !== "open"}
                  onClick={() =>
                    session.dispatch({ type: "retry-data", source: "button" })
                  }
                >
                  {snapshot.dataRetrying
                    ? common.retrying
                    : messages.loading.dataFailed}
                </button>
              ) : null}
              {snapshot.dataStatus === "empty" ? null : snapshot.dataStatus ===
                "unavailable" ? (
                <output className="glide-media-message">
                  {messages.loading.unavailable}
                </output>
              ) : snapshot.media.kind === "no-file" ? (
                <output className="glide-media-message">
                  {messages.loading.noFile}
                </output>
              ) : null}
              {showMedia
                ? retries.map((target) => {
                    const retrying =
                      target === "failed"
                        ? mediaIssues.some(
                            (part) => snapshot.media[part].retrying,
                          )
                        : snapshot.media[target].retrying;
                    return (
                      <button
                        key={target}
                        className="glide-media-message glide-retry-message"
                        type="button"
                        disabled={retrying || snapshot.status !== "open"}
                        onClick={() =>
                          session.dispatch({
                            type: "retry-media",
                            target,
                            source: "button",
                          })
                        }
                      >
                        {retrying
                          ? common.retrying
                          : target === "failed"
                            ? messages.loading.mediaFailed
                            : target === "thumbnail"
                              ? messages.loading.thumbnailFailed
                              : messages.loading.originalFailed}
                      </button>
                    );
                  })
                : null}
              {(snapshot.refreshing && !snapshot.refreshFailed) ||
              (showMedia &&
                !retries.length &&
                !snapshot.dataRetrying &&
                snapshot.media.status !== "ready") ? (
                <output className="glide-media-message">
                  {snapshot.dataStatus === "loading"
                    ? messages.loading.data
                    : snapshot.media.status === "loading"
                      ? messages.loading.image
                      : snapshot.media.kind === "video"
                        ? messages.video.title
                        : messages.loading.unavailable}
                </output>
              ) : null}
              {showMedia &&
              snapshot.media.kind === "video" &&
              snapshot.media.video.status === "failed" ? (
                <button
                  className="glide-media-message glide-retry-message"
                  type="button"
                  disabled={snapshot.status !== "open"}
                  onClick={() =>
                    session.dispatch({ type: "play-video", source: "button" })
                  }
                >
                  {messages.video.loadFailed}
                </button>
              ) : null}
              {snapshot.media.video.retrying ? (
                <button
                  className="glide-media-message glide-retry-message"
                  type="button"
                  disabled
                >
                  {common.retrying}
                </button>
              ) : null}
              {showMedia &&
              snapshot.media.kind === "video" &&
              snapshot.media.video.status === "unsupported" ? (
                <output className="glide-media-message">
                  {messages.video.unsupported}
                </output>
              ) : null}
            </div>
          </div>
          {snapshot.totalCount > 1 ? (
            <>
              <button
                className="glide-nav-zone glide-nav-left"
                type="button"
                aria-label={messages.navigation.previous}
                disabled={
                  snapshot.status !== "open" ||
                  snapshot.refreshing ||
                  failedCollection ||
                  !snapshot.totalCountKnown
                }
                title={messages.navigation.previous}
                onClick={() =>
                  session.dispatch({ type: "previous", source: "button" })
                }
              >
                <span className="glide-nav-icon">
                  <IconChevronLeft size={28} stroke={1.8} aria-hidden="true" />
                </span>
              </button>
              <button
                className="glide-nav-zone glide-nav-right"
                type="button"
                aria-label={messages.navigation.next}
                disabled={
                  snapshot.status !== "open" ||
                  snapshot.refreshing ||
                  failedCollection ||
                  !snapshot.totalCountKnown
                }
                title={messages.navigation.next}
                onClick={() =>
                  session.dispatch({ type: "next", source: "button" })
                }
              >
                <span className="glide-nav-icon">
                  <IconChevronRight size={28} stroke={1.8} aria-hidden="true" />
                </span>
              </button>
            </>
          ) : null}
          <Filmstrip session={session} locale={locale} />
          <div className="glide-top-toolbar-wrapper">
            <div className="glide-top-toolbar">
              <div className="glide-counter-wrapper" ref={jumpPanel}>
                <button
                  className={`glide-counter${jumpOpen ? " active" : ""}`}
                  type="button"
                  disabled={
                    snapshot.totalCount === 0 ||
                    snapshot.status !== "open" ||
                    snapshot.refreshing ||
                    failedCollection ||
                    !snapshot.totalCountKnown
                  }
                  aria-label={messages.navigation.jump}
                  title={messages.navigation.jump}
                  aria-expanded={jumpOpen}
                  onClick={() => {
                    setJumpValue(
                      snapshot.positionValid ? String(snapshot.position) : "",
                    );
                    setJumpOpen(!jumpOpen);
                  }}
                >
                  <span className="glide-counter-current">
                    {snapshot.positionValid ? snapshot.position : "—"}
                  </span>
                  <span className="glide-counter-divider">/</span>
                  <span className="glide-counter-total">
                    {snapshot.totalCountKnown ? snapshot.totalCount : "—"}
                  </span>
                  <IconChevronDown size={11} stroke={1.8} aria-hidden="true" />
                </button>
                {jumpOpen ? (
                  <form
                    className="glide-jump-panel"
                    noValidate
                    onSubmit={(event) => {
                      event.preventDefault();
                      const result = session.dispatch({
                        type: "jump",
                        position: /^\d+$/.test(jumpValue)
                          ? Number(jumpValue)
                          : Number.NaN,
                        source: "position",
                      });
                      if (result === "accepted") setJumpOpen(false);
                    }}
                  >
                    <input
                      ref={jumpInput}
                      disabled={
                        snapshot.status !== "open" ||
                        snapshot.refreshing ||
                        failedCollection ||
                        !snapshot.totalCountKnown
                      }
                      className="glide-jump-input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={snapshot.totalCount}
                      step={1}
                      value={jumpValue}
                      aria-label={messages.navigation.position}
                      onChange={(event) => setJumpValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setJumpOpen(false);
                        }
                      }}
                    />
                    <button
                      className="glide-jump-button"
                      type="submit"
                      disabled={
                        snapshot.status !== "open" ||
                        snapshot.refreshing ||
                        failedCollection ||
                        !snapshot.totalCountKnown
                      }
                      aria-label={messages.navigation.go}
                      title={messages.navigation.go}
                    >
                      <IconArrowRight
                        size={16}
                        stroke={1.8}
                        aria-hidden="true"
                      />
                    </button>
                  </form>
                ) : null}
              </div>
              <button
                className={`glide-tool-btn glide-information-toggle${snapshot.informationOpen ? " active" : ""}`}
                type="button"
                aria-label={messages.information.title}
                title={messages.information.title}
                aria-expanded={snapshot.informationOpen}
                disabled={snapshot.status !== "open" || failedCollection}
                onClick={() =>
                  session.dispatch({
                    type: "toggle-information",
                    source: "button",
                  })
                }
              >
                <IconInfoCircle size={20} stroke={1.8} aria-hidden="true" />
              </button>
              {failedCollection ? null : (
                <ImageControls
                  session={session}
                  snapshot={snapshot}
                  locale={locale}
                />
              )}
              <button
                className="glide-tool-btn glide-close-btn"
                type="button"
                aria-label={common.close}
                title={common.close}
                disabled={snapshot.status !== "open"}
                onClick={() =>
                  session.dispatch({ type: "close", source: "button" })
                }
              >
                <IconX size={20} stroke={1.8} aria-hidden="true" />
              </button>
            </div>
          </div>
          <output
            className={`glide-action-indicator${indicator ? " active" : ""}`}
            aria-live="polite"
            aria-hidden={!indicator}
          >
            <span>{indicatorText.current}</span>
          </output>
        </div>
      </div>,
      document.body,
    );
  }

  function ListEntry({
    props,
    next,
    second,
  }: {
    props: ImageListProps;
    next: HostNext;
    second: unknown;
  }) {
    const scope = React.useContext(Scope);
    const commonOwner = React.useContext(CommonOwner);
    const signature = JSON.stringify([
      scope?.kind,
      scope?.variables,
      props.totalCount,
    ]);
    const generation = React.useRef({
      images: props.images,
      filter: props.filter,
      signature,
      value: 1,
    });
    if (
      generation.current.images !== props.images ||
      generation.current.filter !== props.filter ||
      generation.current.signature !== signature
    ) {
      generation.current = {
        images: props.images,
        filter: props.filter,
        signature,
        value: generation.current.value + 1,
      };
    }
    const matches =
      scope?.descriptor?.filter === props.filter &&
      scope.descriptor.images === props.images &&
      scope.descriptor.totalCount === props.totalCount;
    const entry =
      scope?.kind && scope.variables && matches
        ? ({
            listId: scope.listId,
            generation: generation.current.value,
            kind: scope.kind,
            source: scope.source ?? undefined,
            variables: scope.variables,
            totalCount: props.totalCount,
            images: props.images,
          } satisfies EntrySnapshot)
        : null;
    React.useEffect(() => {
      if (!entry?.source || !scope) return;
      const query = browsingIdentity(entry);
      const page = `${entry.variables.filter.page}/${entry.variables.filter.per_page}`;
      // Retain bounded page fingerprints, not a second index of image IDs.
      let hash = 2166136261;
      for (const image of entry.images)
        for (const character of `${image.id}\0`)
          hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
      const fingerprint = `${entry.images.length}:${hash >>> 0}`;
      const previous = scope.observed.current;
      const changed =
        previous &&
        (previous.query !== query ||
          previous.count !== entry.totalCount ||
          (previous.pages.has(page) &&
            previous.pages.get(page) !== fingerprint));
      const pages =
        previous?.query === query ? previous.pages : new Map<string, string>();
      pages.delete(page);
      pages.set(page, fingerprint);
      if (pages.size > 20) pages.delete(pages.keys().next().value ?? "");
      const revision = (previous?.revision ?? 0) + (changed ? 1 : 0);
      scope.observed.current = {
        query,
        count: entry.totalCount,
        pages,
        revision,
      };
      if (changed) entries.refresh(seedFromEntry(entry), `host:${revision}`);
    });
    const content = next(props, second);
    if (
      entry?.source &&
      React.isValidElement<{
        images?: unknown;
        onPreview?: (index: number, event: React.MouseEvent) => void;
        handleImageOpen?: (index: number) => void;
      }>(content) &&
      content.props.images === props.images
    ) {
      const preview = content.props.onPreview;
      const wall = content.props.handleImageOpen;
      let lastWallPosition: number | null = null;
      if (typeof preview === "function" || typeof wall === "function") {
        const open = (index: number, event?: React.MouseEvent) => {
          if (!preview) {
            if (lastWallPosition === index) return;
            lastWallPosition = index;
            queueMicrotask(() => {
              if (lastWallPosition === index) lastWallPosition = null;
            });
          }
          const image = entry.images[index];
          if (image && typeof api.ReactDOM?.createPortal === "function") {
            const result = imageListAdapter.open({
              entry,
              imageId: image.id,
              intent: preview ? "image-preview" : "image-wall",
              lifetime: scope?.lifetime,
              fallback: () => {
                if (preview && event) preview(index, event);
                else wall?.(index);
              },
            });
            if (result !== "invalid") {
              event?.preventDefault();
              return;
            }
            return;
          }
          if (preview && event) preview(index, event);
          else wall?.(index);
        };
        return (
          <Entry.Provider value={null}>
            {React.cloneElement(
              content,
              preview ? { onPreview: open } : { handleImageOpen: open },
            )}
          </Entry.Provider>
        );
      }
    }
    return (
      <Entry.Provider value={commonOwner && scope?.kind ? null : entry}>
        {content}
      </Entry.Provider>
    );
  }

  function CardEntry({
    props,
    next,
    second,
  }: {
    props: ImageCardProps;
    next: HostNext;
    second: unknown;
  }) {
    const entry = React.useContext(Entry);
    const scope = React.useContext(Scope);
    const { locale, toast } = useNotifications();
    const commonOwner = React.useContext(CommonOwner);
    if (commonOwner && !entry) return next(props, second);
    const preview = props.onPreview;
    const onPreview: ImageCardProps["onPreview"] = preview
      ? (event) => {
          const fallback = () => {
            try {
              toast.toast({
                content: messagesFor(locale).viewer.fallback,
                variant: "warning",
              });
            } catch (error) {
              console.warn(
                "The Stash preview notice could not be shown.",
                error,
              );
            }
            preview(event);
          };
          if (entry && typeof api.ReactDOM?.createPortal === "function") {
            const result = imageListAdapter.open({
              entry,
              imageId: props.image.id,
              intent: "image-preview",
              lifetime: scope?.lifetime,
              fallback,
            });
            if (result !== "invalid") event.preventDefault();
            return;
          }
          fallback();
        }
      : undefined;
    return next({ ...props, onPreview }, second);
  }

  api.patch.instead("App", (props, second, third) => (
    <CommonOwner.Provider value={true}>
      {nextInChain(second, third)(
        props,
        typeof second === "function" ? undefined : second,
      )}
      <ViewerOwner />
    </CommonOwner.Provider>
  ));
  for (const [component, field, kind] of [
    ["GalleryImagesPanel", "gallery", "gallery_images"],
    ["PerformerImagesPanel", "performer", "performer_images"],
    ["PerformerGalleriesPanel", "performer", "performer_galleries"],
    ["StudioPage", "studio", "studio_images"],
    ["TagPage", "tag", "tag_images"],
    ["GalleryAddPanel", "gallery", "gallery_add_images"],
  ] as const) {
    api.patch.instead(component, (props, second, third) => {
      const id = (props as Partial<Record<typeof field, { id?: unknown }>>)[
        field
      ]?.id;
      return (
        <EntitySource.Provider
          value={
            typeof id === "string" && id.length > 0
              ? {
                  kind,
                  entityId: id,
                  ...(kind === "gallery_images" ? { galleryId: id } : {}),
                  ...(kind === "gallery_add_images"
                    ? { excludedGalleryId: id }
                    : {}),
                }
              : null
          }
        >
          {nextInChain(second, third)(
            props,
            typeof second === "function" ? undefined : second,
          )}
        </EntitySource.Provider>
      );
    });
  }
  api.patch.instead("FilteredImageList", (props, second, third) => (
    <FilteredEntry
      props={props as FilteredListProps}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
  api.patch.instead("ImageList", (props, second, third) => (
    <ListEntry
      props={props as ImageListProps}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
  api.patch.instead("ImageCard", (props, second, third) => (
    <CardEntry
      props={props as ImageCardProps}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
  installGalleryEntries(api, entries, EntitySource);
  installGalleryDetailEntries(api, entries);
  return controller;
}
