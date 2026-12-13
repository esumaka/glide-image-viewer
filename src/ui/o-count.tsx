import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconDroplet from "@tabler/icons-react/dist/esm/icons/IconDroplet.mjs";
import IconDropletFilled from "@tabler/icons-react/dist/esm/icons/IconDropletFilled.mjs";
import IconMinus from "@tabler/icons-react/dist/esm/icons/IconMinus.mjs";
import IconRotate from "@tabler/icons-react/dist/esm/icons/IconRotate.mjs";
import type { StashPluginApi } from "../host/stash/types";
import type { ViewerSession, ViewerSnapshot } from "../viewer/session";
import { messagesFor } from "./messages";

export function createOCountControl(api: StashPluginApi) {
  const React = api.React;
  return function OCountControl({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const [expanded, setExpanded] = React.useState(false);
    const messages = messagesFor(locale);
    const count = snapshot.image?.o_counter;
    if (count == null) return null;
    const status = snapshot.oCountWrite.status;
    const editable =
      snapshot.oCountEditable &&
      snapshot.status === "open" &&
      !snapshot.refreshing;
    const disabled =
      !editable || status === "recovering" || status === "blocked";
    const icon =
      count > 0 ? <IconDropletFilled size={16} /> : <IconDroplet size={16} />;
    return (
      <div className="glide-o-count-block">
        <fieldset className="glide-o-count" aria-label={`O Count: ${count}`}>
          {snapshot.oCountEditable ? (
            <>
              <button
                type="button"
                className="glide-o-count-trigger"
                aria-label="O Count +1"
                title="O Count +1"
                disabled={disabled}
                onClick={() =>
                  session.dispatch({
                    type: "increment-o-count",
                    source: "o-count",
                  })
                }
              >
                {icon}
                <span className="glide-o-count-value">{count}</span>
              </button>
              <button
                type="button"
                className={`glide-o-count-more${expanded ? " expanded" : ""}`}
                disabled={!editable}
                aria-expanded={expanded}
                aria-controls={`glide-o-count-actions-${snapshot.image?.id}`}
                aria-label={
                  expanded ? messages.collapseOCount : messages.expandOCount
                }
                title={
                  expanded ? messages.collapseOCount : messages.expandOCount
                }
                onClick={() => setExpanded(!expanded)}
              >
                <IconChevronRight size={13} />
              </button>
              <div
                id={`glide-o-count-actions-${snapshot.image?.id}`}
                className={`glide-o-count-drawer${expanded ? " open" : ""}`}
                aria-hidden={!expanded}
              >
                <button
                  type="button"
                  className="glide-o-count-action"
                  aria-label={messages.decrementOCount}
                  title={messages.decrementOCount}
                  tabIndex={expanded ? 0 : -1}
                  disabled={disabled || count === 0}
                  onClick={() =>
                    session.dispatch({
                      type: "decrement-o-count",
                      source: "o-count",
                    })
                  }
                >
                  <IconMinus size={13} />
                </button>
                <button
                  type="button"
                  className="glide-o-count-action"
                  aria-label={messages.resetOCount}
                  title={messages.resetOCount}
                  tabIndex={expanded ? 0 : -1}
                  disabled={disabled || count === 0}
                  onClick={() =>
                    session.dispatch({
                      type: "reset-o-count",
                      source: "o-count",
                    })
                  }
                >
                  <IconRotate size={13} />
                </button>
              </div>
            </>
          ) : (
            <>
              {icon}
              <span className="glide-o-count-value">{count}</span>
            </>
          )}
        </fieldset>
        {status === "blocked" ? (
          <button
            type="button"
            className="glide-o-count-retry"
            disabled={!editable}
            onClick={() =>
              session.dispatch({ type: "retry-o-count", source: "o-count" })
            }
          >
            {messages.retryOCount}
          </button>
        ) : status === "saving" || status === "recovering" ? (
          <output className="glide-o-count-status">
            {status === "recovering"
              ? messages.recoveringOCount
              : messages.savingRating}
          </output>
        ) : null}
      </div>
    );
  };
}
