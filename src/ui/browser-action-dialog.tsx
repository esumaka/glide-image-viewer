import type { StashPluginApi } from "../host/stash/types";
import type { BrowserActionError } from "../viewer/browser-actions";
import type { ViewerSession } from "../viewer/session";
import { messagesFor } from "./messages";

export function createBrowserActionDialog(api: StashPluginApi) {
  const React = api.React;
  return function BrowserActionDialog({
    session,
    error,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly error: BrowserActionError;
    readonly locale: string;
  }) {
    const { common, viewer } = messagesFor(locale);
    const dialog = React.useRef<HTMLDialogElement>(null);
    const titleId = React.useId();
    const dismiss = () =>
      session.dispatch({ type: "dismiss-browser-error", source: "button" });
    React.useLayoutEffect(() => {
      const node = dialog.current;
      if (!node) return;
      const previous = node.ownerDocument.activeElement;
      if (typeof node.showModal === "function") node.showModal();
      else {
        node.open = true;
        node.querySelector("button")?.focus();
      }
      return () => {
        if (node.open && typeof node.close === "function") node.close();
        if (
          session.getSnapshot().status === "open" &&
          previous instanceof HTMLElement &&
          previous.isConnected
        )
          previous.focus({ preventScroll: true });
      };
    }, [session]);
    const description = {
      "fullscreen-permission": viewer.fullscreen.permissionDenied,
      "fullscreen-unsupported": viewer.fullscreen.unsupported,
      "fullscreen-denied": viewer.fullscreen.requestDenied,
      "fullscreen-unavailable": viewer.fullscreen.unknown,
      "download-unavailable": viewer.download.unavailable,
      "download-failed": viewer.download.failed,
    }[error];
    return (
      <dialog
        className="glide-browser-dialog"
        ref={dialog}
        aria-labelledby={titleId}
        data-glide-keyboard-owner
        onCancel={(event) => {
          event.preventDefault();
          dismiss();
        }}
        onClose={dismiss}
      >
        <strong id={titleId}>
          {error.startsWith("fullscreen-")
            ? viewer.fullscreen.unavailable
            : viewer.download.errorTitle}
        </strong>
        <p>{description}</p>
        <button type="button" onClick={dismiss}>
          {common.close}
        </button>
      </dialog>
    );
  };
}
