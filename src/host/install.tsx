import IconX from "@tabler/icons-react/dist/esm/icons/IconX.mjs";
import type { ReactNode } from "react";
import placeholderSvg from "../assets/placeholder-main.svg?raw";
import { messagesFor } from "../ui/messages";
import {
  type BrowserLease,
  createViewerController,
  type EntrySnapshot,
  type ViewerSession,
} from "../viewer-session";
import type {
  FilteredListProps,
  HostFilterModel,
  HostNext,
  ImageCardProps,
  ImageListProps,
  StashPluginApi,
} from "./types";

const installation = Symbol.for("glide-image-viewer.installation");
type Controller = ReturnType<typeof createViewerController>;
type InstalledApi = StashPluginApi & { [installation]?: Controller };

interface ListScope {
  readonly listId: string;
  readonly kind: EntrySnapshot["kind"] | null;
  readonly descriptor: ImageListProps | null;
  readonly variables: EntrySnapshot["variables"] | null;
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
  return null;
}

export function installImageViewer(
  api: StashPluginApi,
  browser: BrowserLease,
): Controller {
  const installed = api as InstalledApi;
  if (installed[installation]) return installed[installation];
  const React = api.React;
  const controller = createViewerController(browser);
  installed[installation] = controller;
  const Scope = React.createContext<ListScope | null>(null);
  const Entry = React.createContext<EntrySnapshot | null>(null);
  const recoveries = new WeakMap<ViewerSession, () => void>();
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
      const recover = recoveries.get(this.props.session);
      this.props.session.close("error");
      recover?.();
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
    const [listId] = React.useState(() => `glide-list-${++nextListId}`);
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
    return (
      <Scope.Provider
        value={{ listId, kind: entryKind(props.view), descriptor, variables }}
      >
        {content}
      </Scope.Provider>
    );
  }

  function Viewer({ session }: { session: ViewerSession }) {
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      session.getSnapshot,
    );
    const { locale } = api.libraries.Intl.useIntl();
    const messages = messagesFor(locale);
    if (snapshot.status !== "open") return null;
    return api.ReactDOM.createPortal(
      <div
        className="glide-image-viewer"
        role="dialog"
        aria-modal="true"
        aria-label={messages.viewer}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
        onKeyPress={(event) => event.stopPropagation()}
      >
        <div className="glide-main-canvas">
          <img
            className={snapshot.media.url ? undefined : "glide-placeholder"}
            src={
              snapshot.media.url ??
              `data:image/svg+xml,${encodeURIComponent(placeholderSvg)}`
            }
            alt={snapshot.image.title || messages.unavailable}
            draggable={false}
          />
        </div>
        <div className="glide-top-toolbar-wrapper">
          <div className="glide-top-toolbar">
            <button
              className="glide-tool-btn"
              type="button"
              aria-label={messages.close}
              title={messages.close}
              onClick={() =>
                session.dispatch({ type: "close", source: "button" })
              }
            >
              <IconX size={20} stroke={1.8} aria-hidden="true" />
            </button>
          </div>
        </div>
        {snapshot.media.status !== "ready" ? (
          <output className="glide-media-message">
            {snapshot.media.status === "loading"
              ? messages.loading
              : snapshot.media.status === "failed"
                ? messages.thumbnailFailed
                : messages.unavailable}
          </output>
        ) : null}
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
    const session = React.useSyncExternalStore(
      controller.subscribe,
      controller.getSession,
    );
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
            variables: scope.variables,
            totalCount: props.totalCount,
            images: props.images,
          } satisfies EntrySnapshot)
        : null;
    React.useEffect(
      () => () => {
        const current = controller.getSession();
        if (current && current.getSnapshot().entry.listId === scope?.listId)
          current.close("unmount");
      },
      [scope?.listId],
    );
    const owned =
      session && session.getSnapshot().entry.listId === scope?.listId;
    return (
      <Entry.Provider value={entry}>
        {next(props, second)}
        {owned ? (
          <ViewerBoundary session={session}>
            <Viewer session={session} />
          </ViewerBoundary>
        ) : null}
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
    const { locale } = api.libraries.Intl.useIntl();
    const toast = api.hooks.useToast();
    const preview = props.onPreview;
    const onPreview: ImageCardProps["onPreview"] = preview
      ? (event) => {
          const fallback = () => {
            try {
              toast.toast({
                content: messagesFor(locale).fallback,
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
          let accepted = false;
          if (entry && typeof api.ReactDOM?.createPortal === "function") {
            try {
              const result = controller.open(entry, props.image.id);
              accepted = result.status !== "invalid";
              if (result.session) recoveries.set(result.session, fallback);
            } catch {
              accepted = false;
            }
          }
          if (accepted) {
            event.preventDefault();
            return;
          }
          fallback();
        }
      : undefined;
    return next({ ...props, onPreview }, second);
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
  return controller;
}
