import type * as ReactTypes from "react";
import type { EntrySnapshot } from "../../viewer/model";
import { createChildMapper } from "./children";
import type {
  EntryCoordinator,
  EntryLifetime,
  RegisteredEntryAdapter,
} from "./entry-coordinator";
import type { FilteredListProps, HostNext, StashPluginApi } from "./types";

interface Gallery {
  readonly id: string;
  readonly image_count: number;
  readonly paths: { readonly cover?: string | null; readonly preview?: string };
}
interface CardProps {
  readonly gallery: Gallery;
  readonly selecting?: boolean;
}
type Source = NonNullable<EntrySnapshot["source"]>;
interface SourceLifetime {
  readonly source: Source;
  readonly lifetime: EntryLifetime;
}
type Intent = "gallery-button" | "gallery-cover" | "gallery-scrubber";

/** Capture gallery gestures without borrowing the native lightbox's state or pager. */
export function installGalleryEntries(
  api: StashPluginApi,
  entries: EntryCoordinator,
  EntitySource: ReactTypes.Context<Omit<Source, "scopeId"> | null>,
) {
  const React = api.React;
  const mapChildren = createChildMapper(React);
  const Scope = React.createContext<SourceLifetime | null>(null);
  let sequence = 0;
  const galleryAdapter: RegisteredEntryAdapter<{
    readonly source: Source | undefined;
    readonly lifetime: EntryLifetime | undefined;
    readonly gallery: Gallery;
    readonly index: number;
    readonly intent: Intent;
    readonly fallback: () => void;
  }> = entries.registerAdapter({
    toSeed: ({ source, lifetime, gallery, index, intent }) => {
      if (
        !source ||
        typeof api.ReactDOM?.createPortal !== "function" ||
        !gallery.id ||
        !Number.isSafeInteger(index) ||
        index < 0
      )
        return null;
      return {
        lifetime,
        source: { ...source, galleryId: gallery.id },
        listId: source.scopeId,
        kind: "gallery",
        intent,
        targetPosition: index + 1,
        totalCount: null,
        images: [],
        variables: {
          filter: { page: 1, per_page: 50, sort: "path", direction: "ASC" },
          image_filter: {
            galleries: { value: [gallery.id], modifier: "INCLUDES" },
          },
        },
      };
    },
    fallback: (event) => event.fallback(),
  });
  const nextInChain = (second: unknown, third?: HostNext) =>
    (typeof second === "function" ? second : third) as HostNext;

  function open(
    lifetime: SourceLifetime | null,
    gallery: Gallery,
    index: number,
    intent: Intent,
    fallback: () => void,
  ) {
    const source = lifetime?.source;
    return galleryAdapter.open({
      source,
      lifetime: lifetime?.lifetime,
      gallery,
      index,
      intent,
      fallback,
    });
  }

  function Filtered({
    props,
    next,
    second,
  }: {
    props: FilteredListProps;
    next: HostNext;
    second: unknown;
  }) {
    const entity = React.useContext(EntitySource);
    const kind = props.view;
    const entityKind = kind?.replace("_galleries", "_images");
    const valid =
      kind === "galleries" ||
      (["performer_galleries", "studio_galleries", "tag_galleries"].includes(
        kind ?? "",
      ) &&
        (entity?.kind === kind || entity?.kind === entityKind));
    const scopeId = React.useMemo(
      () => `glide-gallery-list-${++sequence}`,
      [kind, entity?.entityId],
    );
    const lifetime = React.useMemo<SourceLifetime | null>(
      () =>
        valid
          ? {
              source: {
                scopeId,
                kind: kind as Source["kind"],
                ...(kind === "galleries" ? {} : { entityId: entity?.entityId }),
              },
              lifetime: entries.register(scopeId),
            }
          : null,
      [scopeId, valid],
    );
    React.useEffect(() => {
      lifetime?.lifetime.activate();
      return () => lifetime?.lifetime.close();
    }, [scopeId, lifetime]);
    return (
      <Scope.Provider value={lifetime}>{next(props, second)}</Scope.Provider>
    );
  }

  function Card({
    props,
    next,
    second,
  }: {
    props: CardProps;
    next: HostNext;
    second: unknown;
  }) {
    const lifetime = React.useContext(Scope);
    const content = next(props, second);
    if (!lifetime || props.selecting) return content;
    return mapChildren(content, (element) => {
      if (element.props.gallery !== props.gallery) return element;
      const preview = element.props.onPreview;
      const scrubber = element.props.onScrubberClick;
      return React.cloneElement(element, {
        ...(typeof preview === "function"
          ? {
              onPreview: (event: ReactTypes.MouseEvent) => {
                if (
                  open(lifetime, props.gallery, 0, "gallery-button", () =>
                    preview(event),
                  ) !== "invalid"
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              },
            }
          : {}),
        ...(typeof scrubber === "function"
          ? {
              onScrubberClick: (index: number) => {
                open(lifetime, props.gallery, index, "gallery-scrubber", () =>
                  scrubber(index),
                );
              },
            }
          : {}),
      });
    });
  }

  function Wall({ element }: { element: ReactTypes.ReactElement<CardProps> }) {
    const lifetime = React.useContext(Scope);
    // The selected Stash version returns an ordinary function component here.
    const render = element.type as ReactTypes.FunctionComponent<CardProps>;
    const content = render(element.props);
    if (!lifetime || !React.isValidElement<Record<string, unknown>>(content))
      return content;
    const gallery = element.props.gallery;
    const click = content.props.onClick;
    const keypress = content.props.onKeyPress;
    if (
      content.type !== "section" ||
      typeof click !== "function" ||
      typeof keypress !== "function"
    )
      return content;
    const children = mapChildren(
      content.props.children as ReactTypes.ReactNode,
      (child) => {
        if (
          child.props.imageCount !== gallery.image_count ||
          typeof child.props.onClick !== "function" ||
          !("previewPath" in child.props)
        )
          return child;
        const native = child.props.onClick;
        return React.cloneElement(child, {
          onClick: (index: number) => {
            open(lifetime, gallery, index, "gallery-scrubber", () =>
              native(index),
            );
          },
        });
      },
    );
    return React.cloneElement(content, {
      children,
      onClick: (event: ReactTypes.MouseEvent) => {
        if (element.props.selecting || gallery.image_count === 0) {
          click(event);
          return;
        }
        if (
          open(lifetime, gallery, 0, "gallery-cover", () => click(event)) ===
          "invalid"
        )
          return;
        event.preventDefault();
        event.stopPropagation();
      },
      onKeyPress: (event: ReactTypes.KeyboardEvent) => {
        if (gallery.image_count === 0) {
          keypress(event);
          return;
        }
        if (
          open(lifetime, gallery, 0, "gallery-cover", () => keypress(event)) ===
          "invalid"
        )
          return;
        event.preventDefault();
        event.stopPropagation();
      },
    });
  }

  function List({
    props,
    next,
    second,
  }: {
    props: { galleries: readonly Gallery[] };
    next: HostNext;
    second: unknown;
  }) {
    const source = React.useContext(Scope)?.source;
    const counts = React.useRef(new Map<string, number>());
    const revision = React.useRef(0);
    React.useEffect(() => {
      const active = entries.getCurrentEntry();
      const gallery = props.galleries.find(
        (item) => item.id === active?.source?.galleryId,
      );
      if (
        source &&
        active?.listId === source.scopeId &&
        gallery &&
        counts.current.has(gallery.id) &&
        counts.current.get(gallery.id) !== gallery.image_count
      )
        entries.refresh(
          {
            source: active.source,
            listId: active.listId,
            kind: active.kind,
            variables: active.variables,
            totalCount: active.totalCount,
            images: active.images,
            imageOffset: active.imageOffset,
            targetPosition: active.targetPosition,
            intent: active.intent,
          },
          `gallery-count:${++revision.current}`,
        );
      const previous = active?.source?.galleryId;
      const retainedCount = previous && counts.current.get(previous);
      counts.current = new Map(
        props.galleries.map((gallery) => [gallery.id, gallery.image_count]),
      );
      // Retain only the active gallery when filtering temporarily removes its card.
      if (
        previous &&
        typeof retainedCount === "number" &&
        !counts.current.has(previous)
      )
        counts.current.set(previous, retainedCount);
    });
    const content = next(props, second);
    if (!source) return content;
    return mapChildren(content, (element) => {
      if (
        typeof element.type !== "function" ||
        !props.galleries.includes(element.props.gallery as Gallery) ||
        !("selecting" in element.props) ||
        "onPreview" in element.props
      )
        return element;
      return (
        <Wall
          key={element.key}
          element={element as unknown as ReactTypes.ReactElement<CardProps>}
        />
      );
    });
  }

  api.patch.instead("FilteredGalleryList", (props, second, third) => (
    <Filtered
      props={props as FilteredListProps}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
  api.patch.instead("GalleryList", (props, second, third) => (
    <List
      props={props as { galleries: readonly Gallery[] }}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
  api.patch.instead("GalleryCard.Image", (props, second, third) => (
    <Card
      props={props as CardProps}
      next={nextInChain(second, third)}
      second={typeof second === "function" ? undefined : second}
    />
  ));
}
