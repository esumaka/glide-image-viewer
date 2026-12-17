import type * as ReactRuntime from "react";
import placeholderSvg from "../assets/placeholder-thumb.svg?raw";
import { createBrowserFilmstripDisplay } from "../host/browser/filmstrip";
import { bindFilmstripInput } from "../host/browser/filmstrip-input";
import { positionBlocked } from "../viewer/browsing/set";
import type { ViewerSession } from "../viewer/session";
import { messagesFor } from "./messages";

const placeholder = `data:image/svg+xml,${encodeURIComponent(placeholderSvg)}`;

/** React owns the shell; the strip owns its window, media patches and motion. */
export function createFilmstripUI(React: typeof ReactRuntime) {
  return React.memo(function Filmstrip({
    session,
    locale,
  }: {
    session: ViewerSession;
    locale: string;
  }) {
    const surface = React.useRef<HTMLElement>(null);
    const track = React.useRef<HTMLDivElement>(null);
    React.useLayoutEffect(() => {
      const node = surface.current;
      if (!node || !track.current) return;
      const browser = createBrowserFilmstripDisplay();
      const messages = messagesFor(locale).viewer.filmstrip;
      browser.track(track.current);
      const detach = session.attachFilmstripDisplay(browser.display);
      const unbind = bindFilmstripInput(node, session);
      let lastFilmstrip = session.getSnapshot().filmstrip;
      let lastMedia = session.getSnapshot().media.thumbnails;
      let lastPosition = -1;
      let wasVisible = false;
      let visibleKey = "";
      let shellKey = "";
      const select = (position: number) =>
        session.dispatch({
          type: "select-filmstrip",
          position,
          source: "filmstrip",
        });
      const update = () => {
        const snapshot = session.getSnapshot();
        const filmstrip = snapshot.filmstrip;
        if (filmstrip.visible) wasVisible = true;
        else if (snapshot.status === "open") wasVisible = false;
        const visible =
          filmstrip.visible || (snapshot.status === "closing" && wasVisible);
        const disabled =
          positionBlocked(snapshot) ||
          snapshot.refreshing ||
          snapshot.initialLoadFailed ||
          !snapshot.totalCountKnown;
        const nextShellKey = `${visible}:${disabled}:${filmstrip.height}:${filmstrip.lift}:${filmstrip.bottom}`;
        if (nextShellKey !== shellKey) {
          shellKey = nextShellKey;
          node.hidden = !visible;
          node.inert = !visible || disabled;
          node.setAttribute("aria-disabled", String(disabled));
          node.setAttribute("aria-hidden", String(!visible));
          node.classList.toggle("glide-filmstrip-hidden", !visible);
          node.style.height = `${filmstrip.height + filmstrip.lift}px`;
          node.style.bottom = `calc(${filmstrip.bottom}px + env(safe-area-inset-bottom, 0px))`;
          node.style.setProperty(
            "--glide-filmstrip-height",
            `${filmstrip.height}px`,
          );
        }
        if (
          filmstrip.visible &&
          (filmstrip !== lastFilmstrip ||
            snapshot.media.thumbnails !== lastMedia ||
            snapshot.position !== lastPosition)
        ) {
          lastFilmstrip = filmstrip;
          lastMedia = snapshot.media.thumbnails;
          lastPosition = snapshot.position;
          const media = new Map(
            lastMedia.map((item) => [item.imageId, item.url]),
          );
          browser.update(
            filmstrip.items.map((item) => {
              const label = messages.selectImage.replace(
                "{position}",
                String(item.position),
              );
              const url = item.imageId ? media.get(item.imageId) : null;
              return {
                position: item.position,
                label,
                title: item.title || label,
                selected: item.position === snapshot.position,
                url: url ?? placeholder,
                placeholder: !url,
              };
            }),
            select,
          );
        }
        const ids = filmstrip.visible
          ? filmstrip.items
              .filter(
                (item) =>
                  item.x < filmstrip.center * 2 && item.x + item.width > 0,
              )
              .flatMap((item) => (item.imageId ? [item.imageId] : []))
          : [];
        const key = JSON.stringify(ids);
        if (key !== visibleKey) {
          // Set before dispatch: media updates may notify synchronously.
          visibleKey = key;
          session.dispatch({
            type: "set-visible-media",
            imageIds: ids,
            source: "layout",
          });
        }
      };
      const unsubscribe = session.subscribe(update);
      update();
      return () => {
        unsubscribe();
        unbind();
        detach();
        browser.track(null);
        session.dispatch({
          type: "set-visible-media",
          imageIds: [],
          source: "layout",
        });
      };
    }, [session, locale]);
    return (
      <nav
        ref={surface}
        className="glide-filmstrip"
        aria-label={messagesFor(locale).viewer.filmstrip.title}
      >
        <div ref={track} className="glide-filmstrip-track" />
      </nav>
    );
  });
}
