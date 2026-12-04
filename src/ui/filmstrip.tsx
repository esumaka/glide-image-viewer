import type * as ReactRuntime from "react";
import placeholderSvg from "../assets/placeholder-thumb.svg?raw";
import type { FilmstripItem } from "../filmstrip";
import { createBrowserFilmstripDisplay } from "../host/filmstrip";
import { bindFilmstripInput } from "../host/filmstrip-input";
import type { ViewerSession } from "../viewer-session";
import { messagesFor } from "./messages";

const placeholder = `data:image/svg+xml,${encodeURIComponent(placeholderSvg)}`;

export function createFilmstripUI(React: typeof ReactRuntime) {
  function Thumbnail({
    item,
    selected,
    label,
    url,
    register,
    session,
  }: {
    item: FilmstripItem;
    selected: boolean;
    label: string;
    url: string | null;
    register: ReturnType<typeof createBrowserFilmstripDisplay>["register"];
    session: ViewerSession;
  }) {
    const ref = React.useCallback(
      (node: HTMLButtonElement | null) => register(item.position, node),
      [register, item.position],
    );
    return (
      <button
        className="glide-filmstrip-item"
        type="button"
        ref={ref}
        aria-label={label}
        aria-current={selected ? "true" : undefined}
        title={item.title || label}
        onClick={() =>
          session.dispatch({
            type: "select-filmstrip",
            position: item.position,
            source: "filmstrip",
          })
        }
      >
        <span className="glide-filmstrip-window">
          <img src={url ?? placeholder} alt="" draggable={false} />
        </span>
      </button>
    );
  }
  return function Filmstrip({
    session,
    locale,
  }: {
    session: ViewerSession;
    locale: string;
  }) {
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      session.getSnapshot,
    );
    const filmstrip = snapshot.filmstrip;
    const surface = React.useRef<HTMLElement>(null);
    React.useLayoutEffect(() => {
      const node = surface.current;
      return node ? bindFilmstripInput(node, session) : undefined;
    }, [session]);
    const browser = React.useMemo(createBrowserFilmstripDisplay, [session]);
    React.useLayoutEffect(
      () => session.attachFilmstripDisplay(browser.display),
      [session, browser],
    );
    const visibleIds = filmstrip.visible
      ? filmstrip.items
          .filter(
            (item) => item.x < filmstrip.center * 2 && item.x + item.width > 0,
          )
          .flatMap((item) => (item.imageId ? [item.imageId] : []))
      : [];
    const visibleKey = JSON.stringify(visibleIds);
    React.useLayoutEffect(() => {
      session.dispatch({
        type: "set-visible-media",
        imageIds: JSON.parse(visibleKey),
        source: "layout",
      });
    }, [session, visibleKey]);
    React.useLayoutEffect(
      () => () => {
        session.dispatch({
          type: "set-visible-media",
          imageIds: [],
          source: "layout",
        });
      },
      [session],
    );
    const messages = messagesFor(locale);
    const media = new Map(
      snapshot.media.thumbnails.map((item) => [item.imageId, item.url]),
    );
    // Keep the last bounded window painted while its visibility transition exits.
    const previous = React.useRef({
      filmstrip,
      media,
      visible: filmstrip.visible,
    });
    if (filmstrip.visible)
      previous.current = { filmstrip, media, visible: true };
    else if (snapshot.status === "open") previous.current.visible = false;
    const presentation = filmstrip.visible
      ? { filmstrip, media }
      : previous.current;
    const visible =
      filmstrip.visible ||
      (snapshot.status === "closing" && previous.current.visible);
    React.useLayoutEffect(() => {
      if (surface.current) surface.current.inert = !visible;
    }, [visible]);
    return (
      <nav
        ref={surface}
        className={`glide-filmstrip${visible ? "" : " glide-filmstrip-hidden"}`}
        aria-label={messages.filmstrip}
        aria-hidden={!visible}
        hidden={!visible}
        style={
          {
            height: filmstrip.height + filmstrip.lift,
            bottom: `calc(${filmstrip.bottom}px + env(safe-area-inset-bottom, 0px))`,
            "--glide-filmstrip-height": `${filmstrip.height}px`,
          } as ReactRuntime.CSSProperties
        }
      >
        <div className="glide-filmstrip-track" ref={browser.track}>
          {presentation.filmstrip.items.map((item) => (
            <Thumbnail
              key={item.position}
              item={item}
              selected={item.position === snapshot.position}
              label={messages.selectImage.replace(
                "{position}",
                String(item.position),
              )}
              url={
                item.imageId
                  ? (presentation.media.get(item.imageId) ?? null)
                  : null
              }
              register={browser.register}
              session={session}
            />
          ))}
        </div>
      </nav>
    );
  };
}
