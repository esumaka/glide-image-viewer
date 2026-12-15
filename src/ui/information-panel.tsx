import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconExternalLink from "@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs";
import IconX from "@tabler/icons-react/dist/esm/icons/IconX.mjs";
import type { MouseEvent, ReactNode } from "react";
import {
  bindInformationHandle,
  createBrowserInformationDisplay,
} from "../host/browser/information";
import type { StashPluginApi } from "../host/stash/types";
import { primaryFile, primaryFileName } from "../viewer/media/primary-file";
import type { ViewerGallery } from "../viewer/model";
import type { ViewerSession, ViewerSnapshot } from "../viewer/session";
import { createInformationText } from "./information-text";
import { createInformationUpdates } from "./information-updates";
import { messagesFor } from "./messages";
import { createOCountControl } from "./o-count";
import { createRatingControl } from "./rating";

function filename(path?: string | null): string {
  return path?.split(/[\\/]/).at(-1) ?? "";
}
function galleryTitle(gallery: ViewerGallery): string {
  return (
    gallery.title ||
    filename(gallery.files?.[0]?.path) ||
    filename(gallery.folder?.path)
  );
}
function sizeLabel(bytes: number): string {
  const unit =
    bytes >= 1073741824 ? 3 : bytes >= 1048576 ? 2 : bytes >= 1024 ? 1 : 0;
  return `${Number((bytes / 1024 ** unit).toFixed(2))} ${["B", "KiB", "MiB", "GiB"][unit]}`;
}

export function createInformationPanel(api: StashPluginApi) {
  const React = api.React;
  const RatingControl = createRatingControl(api);
  const OCountControl = createOCountControl(api);
  const { PanelTitle, Description } = createInformationText(React);
  // Edits retain immediate feedback without refreshing titles and metadata.
  const Actions = React.memo(function InformationActions({
    session,
    snapshot,
    decimal,
    locale,
  }: {
    session: ViewerSession;
    snapshot: ViewerSnapshot;
    decimal: boolean;
    locale: string;
  }) {
    const read = React.useMemo(() => {
      let cached = snapshot;
      return () => {
        if (!snapshot.information.visible) return cached;
        const next = session.getSnapshot();
        if (next.image?.id !== snapshot.image?.id) return cached;
        if (
          next.status !== cached.status ||
          next.refreshing !== cached.refreshing ||
          next.ratingWrite !== cached.ratingWrite ||
          next.oCountWrite !== cached.oCountWrite ||
          next.ratingEditable !== cached.ratingEditable ||
          next.oCountEditable !== cached.oCountEditable ||
          next.image?.rating100 !== cached.image?.rating100 ||
          next.image?.o_counter !== cached.image?.o_counter
        )
          cached = next;
        return cached;
      };
    }, [session, snapshot]);
    const subscribe = React.useCallback(
      (listener: () => void) =>
        snapshot.information.visible ? session.subscribe(listener) : () => {},
      [session, snapshot.information.visible],
    );
    const current = React.useSyncExternalStore(subscribe, read);
    return (
      <div className="glide-information-actions">
        <RatingControl
          key={snapshot.image?.id}
          session={session}
          snapshot={current}
          decimal={decimal}
          locale={locale}
        />
        <OCountControl
          key={`o-count:${snapshot.image?.id}`}
          session={session}
          snapshot={current}
          locale={locale}
        />
      </div>
    );
  });
  const Content = React.memo(function InformationContent({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const { viewer } = messagesFor(locale);
    const history = api.libraries.ReactRouterDOM?.useHistory();
    const configuration = api.utils?.StashService.useConfiguration?.();
    const decimal =
      configuration?.data?.configuration.ui?.ratingSystemOptions?.type ===
      "decimal";
    const image = snapshot.image;
    const guardedSession = React.useMemo<ViewerSession>(
      () => ({
        ...session,
        dispatch(command) {
          if (
            session.getSnapshot().image?.id !== image?.id &&
            (command.source === "rating" ||
              command.source === "o-count" ||
              command.type === "retry-metadata")
          )
            return "ignored";
          return session.dispatch(command);
        },
      }),
      [session, image?.id],
    );
    const { file, dimensions } = primaryFile(image);
    const title = image?.title || primaryFileName(file);
    const enabled = snapshot.status === "open";
    const link = (
      path: string,
      label: ReactNode,
      className = "glide-entity-link",
      accessibleLabel?: string,
    ) => (
      <a
        href={history?.createHref({ pathname: path }) ?? path}
        className={className}
        title={accessibleLabel}
        aria-label={accessibleLabel}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          if (!enabled) return;
          const completed = session.whenClosed();
          session.close("link");
          void completed.then(() => {
            if (history) history.push(path);
            else window.location.assign(path);
          });
        }}
      >
        {label}
        {className === "glide-information-title" ||
        className === "glide-tag" ? null : (
          <IconChevronRight size={11} />
        )}
      </a>
    );
    const row = (label: string, value: ReactNode, vertical = false) =>
      value ? (
        <div className={`glide-meta-row${vertical ? " vertical" : ""}`}>
          <span className="glide-meta-label">{label}</span>
          <div className="glide-meta-value">{value}</div>
        </div>
      ) : null;
    return (
      <div className="glide-information-content">
        <header className="glide-information-header">
          <div className="glide-information-title-row">
            {title && image ? (
              link(
                `/images/${encodeURIComponent(image.id)}`,
                <PanelTitle
                  text={title}
                  active={snapshot.information.visible}
                />,
                "glide-information-title",
                title,
              )
            ) : (
              <span />
            )}
            <button
              type="button"
              className="glide-tool-btn glide-information-close"
              aria-label={viewer.information.close}
              title={viewer.information.close}
              disabled={!enabled}
              onClick={() =>
                session.dispatch({
                  type: "toggle-information",
                  source: "button",
                })
              }
            >
              <IconX size={16} stroke={1.8} />
            </button>
          </div>
          <Actions
            session={guardedSession}
            snapshot={snapshot}
            decimal={decimal}
            locale={locale}
          />
        </header>
        <div className="glide-information-scroll">
          {snapshot.metadataStatus === "loading" ? (
            <output className="glide-information-status">
              {viewer.loading.data}
            </output>
          ) : snapshot.metadataStatus === "failed" ? (
            <button
              type="button"
              className="glide-information-retry"
              disabled={!enabled}
              onClick={() =>
                guardedSession.dispatch({
                  type: "retry-metadata",
                  source: "button",
                })
              }
            >
              {viewer.information.loadFailed}
            </button>
          ) : null}
          {row(viewer.information.date, image?.date)}
          {row(
            viewer.information.resolution,
            dimensions ? `${dimensions.width} × ${dimensions.height}` : null,
          )}
          {row(
            viewer.information.fileSize,
            typeof file?.size === "number" && file.size >= 0
              ? sizeLabel(file.size)
              : null,
          )}
          {row(viewer.information.code, image?.code)}
          {row(viewer.information.photographer, image?.photographer)}
          {row(
            viewer.information.performers,
            image?.performers?.some((entity) => entity.name)
              ? image.performers
                  .filter((entity) => entity.name)
                  .map((entity) => (
                    <React.Fragment key={entity.id}>
                      {link(
                        `/performers/${encodeURIComponent(entity.id)}`,
                        entity.name,
                      )}
                    </React.Fragment>
                  ))
              : null,
          )}
          {row(
            viewer.information.galleries,
            image?.galleries?.some((gallery) => galleryTitle(gallery))
              ? image.galleries
                  .filter((gallery) => galleryTitle(gallery))
                  .map((gallery) => (
                    <React.Fragment key={gallery.id}>
                      {link(
                        `/galleries/${encodeURIComponent(gallery.id)}`,
                        galleryTitle(gallery),
                      )}
                    </React.Fragment>
                  ))
              : null,
          )}
          {row(
            viewer.information.studio,
            image?.studio?.name
              ? link(
                  `/studios/${encodeURIComponent(image.studio.id)}`,
                  image.studio.name,
                )
              : null,
          )}
          {row(
            viewer.information.tags,
            image?.tags?.some((tag) => tag.name)
              ? image.tags
                  .filter((tag) => tag.name)
                  .map((tag) => (
                    <React.Fragment key={tag.id}>
                      {link(
                        `/tags/${encodeURIComponent(tag.id)}`,
                        tag.name,
                        "glide-tag",
                      )}
                    </React.Fragment>
                  ))
              : null,
          )}
          {row(
            viewer.information.description,
            image?.details ? (
              <Description
                key={`${image.id}:${image.details}`}
                active={snapshot.information.visible}
                text={image.details}
                locale={locale}
              />
            ) : null,
            true,
          )}
          {row(
            viewer.information.links,
            image?.urls?.some((url) => url) ? (
              <div className="glide-external-links">
                {image.urls
                  .filter((url) => url)
                  .map((url, index) => (
                    <a
                      key={`${index}:${url}`}
                      href={url}
                      title={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="glide-external-link"
                    >
                      <IconExternalLink size={12} />
                      <span>{url}</span>
                    </a>
                  ))}
              </div>
            ) : null,
            true,
          )}
        </div>
      </div>
    );
  });
  return function InformationPanel({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const updates = React.useMemo(
      () => createInformationUpdates(session),
      [session],
    );
    const content = React.useSyncExternalStore(
      updates.subscribe,
      updates.getSnapshot,
    );
    const { viewer } = messagesFor(locale);
    const panel = React.useRef<HTMLElement>(null);
    const handle = React.useRef<HTMLButtonElement>(null);
    React.useLayoutEffect(() => {
      const node = panel.current;
      return node
        ? session.attachInformationDisplay(
            createBrowserInformationDisplay(node),
          )
        : undefined;
    }, [session]);
    React.useLayoutEffect(() => {
      const node = handle.current;
      return node ? bindInformationHandle(node, session) : undefined;
    }, [session]);
    return (
      <aside
        className="glide-information-panel"
        ref={panel}
        data-glide-pointer-owner="information"
        aria-label={viewer.information.title}
        hidden={!snapshot.information.visible}
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="glide-drawer-handle"
          ref={handle}
          aria-label={viewer.information.dragToClose}
          onClick={(event) => {
            if (event.detail === 0)
              session.dispatch({
                type: "toggle-information",
                source: "button",
              });
          }}
        >
          <span />
        </button>
        <Content session={session} snapshot={content} locale={locale} />
      </aside>
    );
  };
}
