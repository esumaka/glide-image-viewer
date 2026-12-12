import type * as ReactTypes from "react";
import type { EntrySnapshot } from "../../viewer/model";
import { createChildMapper } from "./children";
import type {
  EntryCoordinator,
  EntryLifetime,
  RegisteredEntryAdapter,
} from "./entry-coordinator";
import type { HostNext, StashPluginApi } from "./types";

type Source = NonNullable<EntrySnapshot["source"]>;
type Element = ReactTypes.ReactElement<Record<string, unknown>>;
type Render = ReactTypes.FunctionComponent<Record<string, unknown>>;
interface SourceLifetime {
  readonly source: Source;
  readonly lifetime: EntryLifetime;
}
interface Gallery {
  readonly id: string;
  readonly image_count: number;
  readonly chapters: readonly {
    readonly id: string;
    readonly image_index: number;
  }[];
}
interface Photo {
  readonly key: string;
  readonly src: string;
  readonly width: number;
  readonly height: number;
}

/** Adapt the public route/module outputs without reading React.lazy internals. */
export function installGalleryDetailEntries(
  api: StashPluginApi,
  entries: EntryCoordinator,
) {
  const React = api.React;
  const map = createChildMapper(React);
  let sequence = 0;
  const ChapterScope = React.createContext<SourceLifetime | null>(null);
  const chapterAdapter: RegisteredEntryAdapter<{
    readonly source: Source | null;
    readonly lifetime: EntryLifetime | null;
    readonly gallery: Gallery;
    readonly position: number;
    readonly fallback: () => void;
  }> = entries.registerAdapter({
    toSeed: ({ source, lifetime, gallery, position }) => {
      const chapters = gallery.chapters.filter(
        (chapter) => chapter.image_index === position,
      );
      if (
        !source ||
        chapters.length !== 1 ||
        !Number.isSafeInteger(position) ||
        position < 1 ||
        typeof api.ReactDOM?.createPortal !== "function"
      )
        return null;
      return {
        lifetime: lifetime ?? undefined,
        source: { ...source, chapterId: chapters[0]?.id },
        listId: source.scopeId,
        kind: "gallery",
        intent: "chapter",
        targetPosition: position,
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
  const sceneAdapter: RegisteredEntryAdapter<{
    readonly source: Source;
    readonly lifetime: EntryLifetime;
    readonly photos: readonly Photo[] | undefined;
    readonly index: number;
    readonly fallback: () => void;
  }> = entries.registerAdapter({
    toSeed: ({ source, lifetime, photos, index }) => {
      const selected = photos?.[index];
      if (
        !photos ||
        !selected?.key ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        typeof api.ReactDOM?.createPortal !== "function"
      )
        return null;
      const perPage = Math.min(1000, photos.length);
      const page = Math.floor(index / perPage) + 1;
      const first = (page - 1) * perPage;
      const images = photos.slice(first, first + perPage).map((photo) => ({
        id: photo.key,
        paths: { thumbnail: photo.src },
        visual_files: [
          {
            __typename: "ImageFile" as const,
            width: photo.width,
            height: photo.height,
          },
        ],
      }));
      return {
        lifetime,
        source,
        listId: source.scopeId,
        kind: "gallery",
        intent: "scene-image",
        targetPosition: index + 1,
        totalCount: photos.length,
        images,
        variables: {
          filter: {
            page,
            per_page: perPage,
            sort: "path",
            direction: "ASC",
          },
          image_filter: {
            galleries: {
              value: [source.galleryId ?? ""],
              modifier: "INCLUDES",
            },
          },
        },
      };
    },
    fallback: (event) => event.fallback(),
  });

  function useLifetime(source: Source | null) {
    const lifetime = React.useMemo(
      () =>
        source ? { source, lifetime: entries.register(source.scopeId) } : null,
      [source],
    );
    React.useEffect(() => {
      lifetime?.lifetime.activate();
      return () => {
        lifetime?.lifetime.close();
      };
    }, [lifetime]);
    return lifetime;
  }

  function useRevision(source: Source | null, revision: string) {
    const previous = React.useRef(revision);
    React.useEffect(() => {
      const entry = entries.getCurrentEntry();
      if (
        source &&
        entry?.listId === source.scopeId &&
        previous.current !== revision
      )
        entries.refresh(
          {
            source: entry.source,
            listId: entry.listId,
            kind: entry.kind,
            variables: entry.variables,
            totalCount: entry.totalCount,
            images: entry.images,
            imageOffset: entry.imageOffset,
            targetPosition: entry.targetPosition,
            intent: entry.intent,
          },
          revision,
        );
      previous.current = revision;
    }, [source, revision]);
  }

  function ChapterPage({ element }: { element: Element }) {
    const lifetime = React.useContext(ChapterScope);
    const source = lifetime?.source ?? null;
    const gallery = element.props.gallery as Gallery;
    useRevision(source, `gallery-count:${gallery.image_count}`);
    const content = (element.type as Render)(element.props);
    return map(content, (panel) => {
      if (
        panel.props.gallery !== gallery ||
        typeof panel.props.onClickChapter !== "function"
      )
        return panel;
      const native = panel.props.onClickChapter;
      return React.cloneElement(panel, {
        onClickChapter: (position: number) => {
          chapterAdapter.open({
            source,
            lifetime: lifetime?.lifetime ?? null,
            gallery,
            position,
            fallback: () => native(position),
          });
        },
      });
    });
  }

  function wrapLoader(render: Render): Render {
    return function ChapterLoader(props) {
      const content = render(props);
      const element = React.isValidElement<Record<string, unknown>>(content)
        ? content
        : null;
      const gallery = element?.props.gallery as Gallery | undefined;
      const match = props.match as { params?: { id?: string } } | undefined;
      const id = match?.params?.id ?? gallery?.id;
      const source = React.useMemo<Source | null>(
        () =>
          id
            ? {
                scopeId: `glide-chapter-${++sequence}`,
                kind: "gallery_chapter",
                galleryId: id,
              }
            : null,
        [id],
      );
      const lifetime = useLifetime(source);
      return (
        <ChapterScope.Provider value={lifetime}>
          {element &&
          gallery?.id === id &&
          typeof element.type === "function" ? (
            <ChapterPage element={element} />
          ) : (
            content
          )}
        </ChapterScope.Provider>
      );
    };
  }

  const loaders = new WeakMap<Render, Render>();
  const routes = new WeakMap<object, ReactTypes.ElementType>();
  const load = api.loadableComponents?.Galleries;
  if (load)
    api.patch.instead("App", (props, second, third) => {
      const next = (typeof second === "function" ? second : third) as HostNext;
      return map(
        next(props, typeof second === "function" ? undefined : second),
        (route) => {
          const original = route.props.component;
          if (
            route.props.path !== "/galleries" ||
            !original ||
            (typeof original !== "object" && typeof original !== "function")
          )
            return route;
          let wrapped = routes.get(original);
          if (!wrapped) {
            wrapped = React.lazy(() =>
              load()
                .then((module) => ({
                  default: function ChapterRoutes(
                    props: Record<string, unknown>,
                  ) {
                    return map(module.default(props), (route) => {
                      if (
                        route.props.path !== "/galleries/:id/:tab?" ||
                        typeof route.props.component !== "function"
                      )
                        return route;
                      const render = route.props.component as Render;
                      let wrapped = loaders.get(render);
                      if (!wrapped) {
                        wrapped = wrapLoader(render);
                        loaders.set(render, wrapped);
                      }
                      return React.cloneElement(route, { component: wrapped });
                    });
                  },
                }))
                .catch(() => ({ default: original as Render })),
            );
            routes.set(original, wrapped);
          }
          return React.cloneElement(route, { component: wrapped });
        },
      );
    });

  function ScenePhotos({
    render,
    props,
    lifetime,
  }: {
    render: Render;
    props: Record<string, unknown>;
    lifetime: SourceLifetime;
  }) {
    const source = lifetime.source;
    const content = render(props);
    let photos: readonly Photo[] | undefined;
    const mapped = map(content, (grid) => {
      if (
        !Array.isArray(grid.props.photos) ||
        typeof grid.props.onClick !== "function"
      )
        return grid;
      photos = grid.props.photos as readonly Photo[];
      // The host owns the full live array. The callback holds only a weak reference;
      // the controller receives a copied, bounded segment at the time of the gesture.
      const live = new WeakRef(photos);
      const native = grid.props.onClick;
      return React.cloneElement(grid, {
        onClick: (event: ReactTypes.MouseEvent, value: { index: number }) => {
          if (!lifetime.lifetime.active) return;
          const index = value.index;
          sceneAdapter.open({
            source,
            lifetime: lifetime.lifetime,
            photos: live.deref(),
            index,
            fallback: () => native(event, value),
          });
        },
      });
    });
    // A scalar digest observes an actual host result change without retaining IDs.
    let hash = 2166136261;
    for (const photo of photos ?? []) {
      hash = Math.imul(hash ^ photo.key.length, 16777619);
      for (const char of photo.key)
        hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    }
    useRevision(source, `scene-photos:${photos?.length}:${hash}`);
    return mapped;
  }

  const loadViewer = api.loadableComponents?.GalleryViewer;
  if (loadViewer) {
    const load = loadViewer;
    const viewers = new WeakMap<object, ReactTypes.ElementType>();
    function SceneTab({
      props,
      next,
      second,
    }: {
      props: Record<string, unknown>;
      next: HostNext;
      second: unknown;
    }) {
      const scene = props.scene as
        | { id: string; galleries: readonly { id: string }[] }
        | undefined;
      const galleryId =
        scene?.galleries?.length === 1 ? scene.galleries[0]?.id : undefined;
      const source = React.useMemo<Source | null>(
        () =>
          scene?.id && galleryId
            ? {
                scopeId: `glide-scene-gallery-${++sequence}`,
                kind: "scene_gallery",
                entityId: scene.id,
                galleryId,
              }
            : null,
        [scene?.id, galleryId],
      );
      const lifetime = useLifetime(source);
      const content = next(props, second);
      if (!source) return content;
      return map(content, (element) => {
        if (
          element.props.galleryId !== galleryId ||
          (typeof element.type !== "function" &&
            typeof element.type !== "object")
        )
          return element;
        let wrapped = viewers.get(element.type);
        if (!wrapped) {
          const original = element.type;
          wrapped = React.lazy(() =>
            load()
              .then((module) => ({
                default: function SceneViewer({
                  lifetime,
                  ...props
                }: Record<string, unknown>): ReactTypes.ReactNode {
                  return (
                    <ScenePhotos
                      render={module.default}
                      props={props}
                      lifetime={lifetime as SourceLifetime}
                    />
                  );
                },
              }))
              .catch(() => ({ default: original as Render })),
          );
          viewers.set(element.type, wrapped);
        }
        return React.createElement(wrapped, {
          ...element.props,
          lifetime,
          key: element.key,
        });
      });
    }
    api.patch.instead("ScenePage.TabContent", (props, second, third) => (
      <SceneTab
        props={props as Record<string, unknown>}
        next={(typeof second === "function" ? second : third) as HostNext}
        second={typeof second === "function" ? undefined : second}
      />
    ));
  }
}
