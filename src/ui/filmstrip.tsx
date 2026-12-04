import type * as ReactRuntime from "react";
import placeholderSvg from "../assets/placeholder-thumb.svg?raw";
import { createBrowserFilmstripDisplay } from "../host/filmstrip";
import { bindFilmstripInput } from "../host/filmstrip-input";
import type { ViewerSession } from "../viewer-session";
import { messagesFor } from "./messages";

const placeholder = `data:image/svg+xml,${encodeURIComponent(placeholderSvg)}`;

export function createFilmstripUI(React: typeof ReactRuntime) {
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
      browser.update(
        presentation.filmstrip.items.map((item) => {
          const label = messages.selectImage.replace(
            "{position}",
            String(item.position),
          );
          return {
            position: item.position,
            label,
            title: item.title || label,
            selected: item.position === snapshot.position,
            url:
              (item.imageId ? presentation.media.get(item.imageId) : null) ??
              placeholder,
          };
        }),
        (position) =>
          session.dispatch({
            type: "select-filmstrip",
            position,
            source: "filmstrip",
          }),
      );
    }, [
      browser,
      presentation.filmstrip,
      presentation.media,
      messages,
      session,
      snapshot.position,
    ]);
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
        <div className="glide-filmstrip-track" ref={browser.track} />
      </nav>
    );
  };
}
