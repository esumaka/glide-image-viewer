import IconArrowUpRight from "@tabler/icons-react/dist/esm/icons/IconArrowUpRight.mjs";
import IconChevronDown from "@tabler/icons-react/dist/esm/icons/IconChevronDown.mjs";
import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconChevronUp from "@tabler/icons-react/dist/esm/icons/IconChevronUp.mjs";
import IconExternalLink from "@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs";
import IconX from "@tabler/icons-react/dist/esm/icons/IconX.mjs";
import type { MouseEvent, ReactNode } from "react";
import {
  bindInformationHandle,
  createBrowserInformationDisplay,
} from "../host/information";
import type { StashPluginApi } from "../host/types";
import type {
  ViewerGallery,
  ViewerSession,
  ViewerSnapshot,
} from "../viewer-session";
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
  function PanelTitle({ text }: { readonly text: string }) {
    const probe = React.useRef<HTMLSpanElement>(null);
    const [visible, setVisible] = React.useState(text);
    React.useLayoutEffect(() => {
      const element = probe.current;
      if (!element) return;
      let measuredWidth = 0;
      const characters =
        typeof Intl.Segmenter === "function"
          ? Array.from(
              new Intl.Segmenter(undefined, {
                granularity: "grapheme",
              }).segment(text),
              (part) => part.segment,
            )
          : Array.from(text);
      const measure = () => {
        const width = element.clientWidth;
        measuredWidth = width;
        if (!width) {
          setVisible(text);
          return;
        }
        const compact = window.innerWidth < 1024;
        const maximumHeight = compact
          ? 0
          : Number.parseFloat(getComputedStyle(element).lineHeight) * 3 + 1;
        const fits = (candidate: string) => {
          if (element.textContent !== candidate)
            element.textContent = candidate;
          return compact
            ? element.scrollWidth <= width
            : element.offsetHeight <= maximumHeight;
        };
        if (fits(text)) {
          setVisible(text);
          return;
        }
        const shorten = (count: number) => {
          if (!compact)
            return `${characters.slice(0, count).join("").trimEnd()}...`;
          const tail = Math.floor(count / 2);
          return `${characters.slice(0, count - tail).join("")}...${tail ? characters.slice(-tail).join("") : ""}`;
        };
        let low = Math.min(2, characters.length),
          high = characters.length - 1;
        while (low < high) {
          const middle = Math.ceil((low + high) / 2);
          if (fits(shorten(middle))) low = middle;
          else high = middle - 1;
        }
        setVisible(shorten(low));
      };
      measure();
      const observer =
        typeof ResizeObserver === "function"
          ? new ResizeObserver((entries) => {
              // Height changes follow title updates; only width changes can
              // invalidate the wrapping result already measured in this effect.
              if (
                entries.some(
                  (entry) =>
                    Math.round(entry.contentRect.width) !== measuredWidth,
                )
              )
                measure();
            })
          : undefined;
      observer?.observe(element.parentElement ?? element);
      window.addEventListener("resize", measure);
      document.fonts?.addEventListener("loadingdone", measure);
      return () => {
        observer?.disconnect();
        window.removeEventListener("resize", measure);
        document.fonts?.removeEventListener("loadingdone", measure);
      };
    }, [text]);
    return (
      <span className="glide-title-label">
        <span>{visible}</span>
        <span ref={probe} className="glide-title-measure" aria-hidden="true">
          {text}
        </span>
      </span>
    );
  }
  function Description({
    text,
    locale,
  }: {
    readonly text: string;
    readonly locale: string;
  }) {
    const messages = messagesFor(locale);
    const element = React.useRef<HTMLDivElement>(null);
    const [expanded, setExpanded] = React.useState(false);
    const [overflow, setOverflow] = React.useState(false);
    React.useLayoutEffect(() => {
      const node = element.current;
      if (!node) return;
      const measure = () => {
        node.classList.remove("expanded");
        setOverflow(node.scrollHeight > node.clientHeight + 1);
        node.classList.toggle("expanded", expanded);
      };
      measure();
      const observer =
        typeof ResizeObserver === "function"
          ? new ResizeObserver(measure)
          : undefined;
      observer?.observe(node);
      document.fonts?.addEventListener("loadingdone", measure);
      return () => {
        observer?.disconnect();
        document.fonts?.removeEventListener("loadingdone", measure);
      };
    }, [expanded]);
    return (
      <div className="glide-description-block">
        <div
          ref={element}
          className={`glide-description${expanded ? " expanded" : ""}`}
        >
          {text}
        </div>
        {overflow ? (
          <button
            type="button"
            className="glide-expand-description"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? messages.showLess : messages.readMore}
            {expanded ? (
              <IconChevronUp size={11} />
            ) : (
              <IconChevronDown size={11} />
            )}
          </button>
        ) : null}
      </div>
    );
  }
  return function InformationPanel({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const messages = messagesFor(locale);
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
    const history = api.libraries.ReactRouterDOM?.useHistory();
    const configuration = api.utils?.StashService.useConfiguration?.();
    const decimal =
      configuration?.data?.configuration.ui?.ratingSystemOptions?.type ===
      "decimal";
    const image = snapshot.image;
    const mainFile = image?.visual_files?.[0];
    const title =
      image?.title || mainFile?.basename || filename(mainFile?.path);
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
        {className === "glide-information-title" ? (
          <IconArrowUpRight size={14} />
        ) : className === "glide-tag" ? null : (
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
      <aside
        className="glide-information-panel"
        ref={panel}
        data-glide-pointer-owner="information"
        aria-label={messages.information}
        hidden={!snapshot.information.visible}
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="glide-drawer-handle"
          ref={handle}
          aria-label={messages.dragInformation}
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
        <div className="glide-information-content">
          <header className="glide-information-header">
            <div className="glide-information-title-row">
              {title && image ? (
                link(
                  `/images/${encodeURIComponent(image.id)}`,
                  <PanelTitle text={title} />,
                  "glide-information-title",
                  title,
                )
              ) : (
                <span />
              )}
              <button
                type="button"
                className="glide-tool-btn glide-information-close"
                aria-label={messages.closeInformation}
                title={messages.closeInformation}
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
            <div className="glide-information-actions">
              <RatingControl
                key={image?.id}
                session={session}
                snapshot={snapshot}
                decimal={decimal}
                locale={locale}
              />
              <OCountControl
                key={`o-count:${image?.id}`}
                session={session}
                snapshot={snapshot}
                locale={locale}
              />
            </div>
          </header>
          <div className="glide-information-scroll">
            {snapshot.metadataStatus === "loading" ? (
              <output className="glide-information-status">
                {messages.loadingData}
              </output>
            ) : snapshot.metadataStatus === "failed" ? (
              <button
                type="button"
                className="glide-information-retry"
                disabled={!enabled}
                onClick={() =>
                  session.dispatch({ type: "retry-metadata", source: "button" })
                }
              >
                {messages.metadataFailed}
              </button>
            ) : null}
            {row(messages.date, image?.date)}
            {row(
              messages.resolution,
              mainFile && mainFile.width > 0 && mainFile.height > 0
                ? `${mainFile.width} × ${mainFile.height}`
                : null,
            )}
            {row(
              messages.fileSize,
              typeof mainFile?.size === "number" && mainFile.size >= 0
                ? sizeLabel(mainFile.size)
                : null,
            )}
            {row(messages.code, image?.code)}
            {row(messages.photographer, image?.photographer)}
            {row(
              messages.performers,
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
              messages.galleries,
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
              messages.studio,
              image?.studio?.name
                ? link(
                    `/studios/${encodeURIComponent(image.studio.id)}`,
                    image.studio.name,
                  )
                : null,
            )}
            {row(
              messages.tags,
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
              messages.description,
              image?.details ? (
                <Description
                  key={`${image.id}:${image.details}`}
                  text={image.details}
                  locale={locale}
                />
              ) : null,
              true,
            )}
            {row(
              messages.links,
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
      </aside>
    );
  };
}
