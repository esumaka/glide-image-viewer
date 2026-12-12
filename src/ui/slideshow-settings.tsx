import IconArrowsShuffle from "@tabler/icons-react/dist/esm/icons/IconArrowsShuffle.mjs";
import IconMinus from "@tabler/icons-react/dist/esm/icons/IconMinus.mjs";
import IconPlus from "@tabler/icons-react/dist/esm/icons/IconPlus.mjs";
import IconRepeat from "@tabler/icons-react/dist/esm/icons/IconRepeat.mjs";
import IconToggleLeft from "@tabler/icons-react/dist/esm/icons/IconToggleLeft.mjs";
import IconToggleRight from "@tabler/icons-react/dist/esm/icons/IconToggleRight.mjs";
import type * as ReactTypes from "react";
import type { ViewerSession, ViewerSnapshot } from "../viewer/session";
import { messagesFor } from "./messages";

export function createSlideshowSettings(React: typeof ReactTypes) {
  return function SlideshowSettings({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const messages = messagesFor(locale);
    const { delay, loop, random } = snapshot.slideshow;
    const [editing, setEditing] = React.useState(false);
    const [draft, setDraft] = React.useState("");
    const input = React.useRef<HTMLInputElement>(null);
    React.useEffect(() => {
      if (!editing) return;
      input.current?.focus();
      input.current?.select();
    }, [editing]);
    const setDelay = (value: string) => {
      session.dispatch({ type: "set-slideshow-delay", value, source: "menu" });
      setEditing(false);
    };
    return (
      <>
        <div className="glide-submenu-input-row">
          <span>{messages.slideInterval}</span>
          <div className="glide-stepper">
            <button
              className="glide-stepper-button"
              type="button"
              aria-label={messages.subtractSecond}
              title={messages.subtractSecond}
              disabled={delay <= 1}
              onClick={() => setDelay(String(delay - 1))}
            >
              <IconMinus size={12} stroke={1.8} aria-hidden="true" />
            </button>
            {editing ? (
              <input
                ref={input}
                className="glide-stepper-input"
                aria-label={messages.editInterval}
                type="text"
                inputMode="numeric"
                maxLength={2}
                value={draft}
                onChange={(event) =>
                  setDraft(event.target.value.replace(/\D/g, "").slice(0, 2))
                }
                onBlur={() => setDelay(draft)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setDelay(draft);
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setEditing(false);
                  }
                }}
              />
            ) : (
              <button
                className="glide-stepper-value"
                type="button"
                aria-label={messages.editInterval}
                title={messages.editInterval}
                onClick={() => {
                  setDraft(String(delay));
                  setEditing(true);
                }}
              >
                {delay}s
              </button>
            )}
            <button
              className="glide-stepper-button"
              type="button"
              aria-label={messages.addSecond}
              title={messages.addSecond}
              disabled={delay >= 60}
              onClick={() => setDelay(String(delay + 1))}
            >
              <IconPlus size={12} stroke={1.8} aria-hidden="true" />
            </button>
          </div>
        </div>
        <button
          className="glide-menu-item"
          type="button"
          role="menuitemcheckbox"
          aria-label={messages.loopPlayback}
          aria-checked={loop}
          onClick={() =>
            session.dispatch({ type: "toggle-slideshow-loop", source: "menu" })
          }
        >
          <span className="glide-menu-item-left">
            <IconRepeat size={16} stroke={1.8} aria-hidden="true" />
            <span>{messages.loopPlayback}</span>
          </span>
          {loop ? (
            <IconToggleRight
              className="glide-menu-selection"
              size={18}
              stroke={1.8}
              aria-hidden="true"
            />
          ) : (
            <IconToggleLeft size={18} stroke={1.8} aria-hidden="true" />
          )}
        </button>
        <button
          className="glide-menu-item"
          type="button"
          role="menuitemcheckbox"
          aria-label={messages.randomPlayback}
          aria-checked={random}
          onClick={() =>
            session.dispatch({
              type: "toggle-slideshow-random",
              source: "menu",
            })
          }
        >
          <span className="glide-menu-item-left">
            <IconArrowsShuffle size={16} stroke={1.8} aria-hidden="true" />
            <span>{messages.randomPlayback}</span>
          </span>
          {random ? (
            <IconToggleRight
              className="glide-menu-selection"
              size={18}
              stroke={1.8}
              aria-hidden="true"
            />
          ) : (
            <IconToggleLeft size={18} stroke={1.8} aria-hidden="true" />
          )}
        </button>
      </>
    );
  };
}
