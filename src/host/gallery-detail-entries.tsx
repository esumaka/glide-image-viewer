import type * as ReactTypes from "react";
import type { createViewerController, EntrySnapshot } from "../viewer-session";
import type { HostNext, StashPluginApi } from "./types";

type Source = NonNullable<EntrySnapshot["source"]>;
type Element = ReactTypes.ReactElement<Record<string, unknown>>;
type Render = ReactTypes.FunctionComponent<Record<string, unknown>>;
interface SourceLifetime {
  readonly source: Source;
  active: boolean;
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
  controller: ReturnType<typeof createViewerController>,
) {
  const React = api.React;
  let sequence = 0;
  const ChapterScope = React.createContext<SourceLifetime | null>(null);

  function useLifetime(source: Source | null) {
    const lifetime = React.useMemo(
      () => (source ? { source, active: true } : null),
      [source],
    );
    React.useEffect(() => {
      if (lifetime) lifetime.active = true;
      return () => {
        if (!lifetime) return;
        lifetime.active = false;
        controller.closeEntry(lifetime.source.scopeId);
      };
    }, [lifetime]);
    return lifetime;
  }

  function map(
    node: ReactTypes.ReactNode,
    transform: (element: Element) => ReactTypes.ReactNode,
  ): ReactTypes.ReactNode {
    return React.Children.map(node, (child) => {
      if (!React.isValidElement<Record<string, unknown>>(child)) return child;
      const element =
        child.props.children === undefined
          ? child
          : React.cloneElement(child, {
              children: map(
                child.props.children as ReactTypes.ReactNode,
                transform,
              ),
            });
      return transform(element);
    });
  }

  function useRevision(source: Source | null, revision: string) {
    const previous = React.useRef(revision);
    React.useEffect(() => {
      const entry = controller.getSession()?.getSnapshot().entry;
      if (
        source &&
        entry?.listId === source.scopeId &&
        previous.current !== revision
      )
        controller.refresh(entry, revision);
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
          if (lifetime && !lifetime.active) return;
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
            return native(position);
          const entry: EntrySnapshot = {
            source: { ...source, chapterId: chapters[0]?.id },
            listId: source.scopeId,
            generation: 1,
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
          if (controller.open(entry, "").status === "invalid") native(position);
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
          if (!lifetime.active) return;
          const photos = live.deref();
          const index = value.index;
          const selected = photos?.[index];
          if (
            !photos ||
            !selected?.key ||
            !Number.isSafeInteger(index) ||
            index < 0 ||
            typeof api.ReactDOM?.createPortal !== "function"
          )
            return native(event, value);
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
          const entry: EntrySnapshot = {
            source,
            listId: source.scopeId,
            generation: 1,
            kind: "gallery",
            intent: "gallery-position",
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
          if (controller.open(entry, selected.key).status === "invalid")
            native(event, value);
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
