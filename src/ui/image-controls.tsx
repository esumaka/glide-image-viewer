import IconAdjustmentsHorizontal from "@tabler/icons-react/dist/esm/icons/IconAdjustmentsHorizontal.mjs";
import IconArrowAutofitHeight from "@tabler/icons-react/dist/esm/icons/IconArrowAutofitHeight.mjs";
import IconArrowAutofitWidth from "@tabler/icons-react/dist/esm/icons/IconArrowAutofitWidth.mjs";
import IconAspectRatio from "@tabler/icons-react/dist/esm/icons/IconAspectRatio.mjs";
import IconCheck from "@tabler/icons-react/dist/esm/icons/IconCheck.mjs";
import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconCircleOff from "@tabler/icons-react/dist/esm/icons/IconCircleOff.mjs";
import IconDots from "@tabler/icons-react/dist/esm/icons/IconDots.mjs";
import IconDownload from "@tabler/icons-react/dist/esm/icons/IconDownload.mjs";
import IconLock from "@tabler/icons-react/dist/esm/icons/IconLock.mjs";
import IconLockOpen from "@tabler/icons-react/dist/esm/icons/IconLockOpen.mjs";
import IconMaximize from "@tabler/icons-react/dist/esm/icons/IconMaximize.mjs";
import IconMinimize from "@tabler/icons-react/dist/esm/icons/IconMinimize.mjs";
import IconMinus from "@tabler/icons-react/dist/esm/icons/IconMinus.mjs";
import IconPlayerPauseFilled from "@tabler/icons-react/dist/esm/icons/IconPlayerPauseFilled.mjs";
import IconPlayerPlayFilled from "@tabler/icons-react/dist/esm/icons/IconPlayerPlayFilled.mjs";
import IconPlus from "@tabler/icons-react/dist/esm/icons/IconPlus.mjs";
import IconRotate2 from "@tabler/icons-react/dist/esm/icons/IconRotate2.mjs";
import IconRotate360 from "@tabler/icons-react/dist/esm/icons/IconRotate360.mjs";
import IconRotateClockwise2 from "@tabler/icons-react/dist/esm/icons/IconRotateClockwise2.mjs";
import IconSlideshow from "@tabler/icons-react/dist/esm/icons/IconSlideshow.mjs";
import IconToggleLeft from "@tabler/icons-react/dist/esm/icons/IconToggleLeft.mjs";
import IconToggleRight from "@tabler/icons-react/dist/esm/icons/IconToggleRight.mjs";
import IconZoomIn from "@tabler/icons-react/dist/esm/icons/IconZoomIn.mjs";
import IconZoomOut from "@tabler/icons-react/dist/esm/icons/IconZoomOut.mjs";
import IconZoomReset from "@tabler/icons-react/dist/esm/icons/IconZoomReset.mjs";
import type {
  KeyboardEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
} from "react";
import type { StashPluginApi } from "../host/stash/types";
import { positionBlocked } from "../viewer/browsing/set";
import type { ImageViewCommand, ImageViewSnapshot } from "../viewer/image/view";
import { primaryFileDownload } from "../viewer/media/primary-file";
import type { ViewerSession, ViewerSnapshot } from "../viewer/session";
import { messagesFor } from "./messages";
import { createSlideshowSettings } from "./slideshow-settings";

export function imageViewFeedback(
  view: ImageViewSnapshot,
  messages: ReturnType<typeof messagesFor>["viewer"],
) {
  const action = view.feedback;
  if (!action) return null;
  if (action.type === "zoom") return `${Math.round(action.zoom * 100)}%`;
  if (action.type === "lock")
    return action.locked ? messages.zoom.locked : messages.zoom.unlocked;
  if (action.type === "rotation")
    return {
      0: messages.rotation.none,
      [-90]: messages.rotation.left,
      90: messages.rotation.right,
      180: messages.rotation.halfTurn,
    }[action.rotation];
  return {
    "fit-window": messages.viewMode.fitWindow,
    "fit-width": messages.viewMode.fitWidth,
    "fit-height": messages.viewMode.fitHeight,
    original: messages.viewMode.originalSize,
  }[action.mode];
}

export function createImageControls(api: Pick<StashPluginApi, "React">) {
  const React = api.React;
  const SlideshowSettings = createSlideshowSettings(React);
  return function ImageControls({
    session,
    snapshot,
    locale,
  }: {
    readonly session: ViewerSession;
    readonly snapshot: ViewerSnapshot;
    readonly locale: string;
  }) {
    const messages = messagesFor(locale).viewer;
    const view = snapshot.view;
    const enabled = snapshot.status === "open" && view.enabled;
    const [open, setOpen] = React.useState(false);
    const [submenu, setSubmenu] = React.useState<string | null>(null);
    const menu = React.useRef<HTMLDivElement>(null);
    const toggle = React.useRef<HTMLButtonElement>(null);
    const enterSubmenu = React.useRef(false);
    React.useLayoutEffect(() => {
      if (!submenu || !enterSubmenu.current) return;
      enterSubmenu.current = false;
      menu.current
        ?.querySelector<HTMLButtonElement>(
          ".submenu-active .glide-submenu button:not(:disabled)",
        )
        ?.focus();
    }, [submenu]);
    React.useEffect(() => {
      if (!open) return;
      const dismiss = (event: PointerEvent) => {
        if (
          event.target instanceof Node &&
          !menu.current?.contains(event.target) &&
          !toggle.current?.contains(event.target)
        )
          setOpen(false);
      };
      document.addEventListener("pointerdown", dismiss);
      return () => document.removeEventListener("pointerdown", dismiss);
    }, [open]);
    const hoverSubmenu = (event: ReactPointerEvent, key: string | null) => {
      if (
        event.pointerType === "mouse" &&
        (menu.current?.getBoundingClientRect().width ?? 0) >= 399
      )
        setSubmenu(key);
    };
    const handleMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Tab") return;
      event.stopPropagation();
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("input, textarea, select, [contenteditable='true']"))
        return;
      const panel = event.currentTarget;
      const nested = target.closest<HTMLElement>(".glide-submenu");
      if (event.key === "Escape" || event.key === "ArrowLeft") {
        event.preventDefault();
        if (submenu) {
          panel
            .querySelector<HTMLButtonElement>(
              ".submenu-active > .glide-submenu-toggle",
            )
            ?.focus();
          setSubmenu(null);
        } else if (event.key === "Escape") setOpen(false);
        return;
      }
      if (event.key === "ArrowRight") {
        const group = target.closest<HTMLElement>(".glide-menu-group");
        if (!nested && group?.dataset.submenu) {
          event.preventDefault();
          if (submenu === group.dataset.submenu) {
            group
              .querySelector<HTMLButtonElement>(
                ".glide-submenu button:not(:disabled)",
              )
              ?.focus();
          } else {
            enterSubmenu.current = true;
            setSubmenu(group.dataset.submenu);
          }
        }
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const scope = nested ?? panel;
      const buttons = Array.from(
        scope.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      ).filter((button) => button.closest(".glide-submenu") === nested);
      const index = buttons.indexOf(target as HTMLButtonElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
              buttons.length;
      buttons[next]?.focus();
    };
    const send = (command: ImageViewCommand) => session.dispatch(command);
    const modes = [
      {
        mode: "fit-window",
        label: messages.viewMode.fitWindow,
        Icon: IconAspectRatio,
      },
      {
        mode: "fit-width",
        label: messages.viewMode.fitWidth,
        Icon: IconArrowAutofitWidth,
      },
      {
        mode: "fit-height",
        label: messages.viewMode.fitHeight,
        Icon: IconArrowAutofitHeight,
      },
      {
        mode: "original",
        label: messages.viewMode.originalSize,
        Icon: IconZoomReset,
      },
    ] as const;
    const rotations = [
      { rotation: 0, label: messages.rotation.none, Icon: IconCircleOff },
      { rotation: -90, label: messages.rotation.left, Icon: IconRotate2 },
      {
        rotation: 90,
        label: messages.rotation.right,
        Icon: IconRotateClockwise2,
      },
      { rotation: 180, label: messages.rotation.halfTurn, Icon: IconRotate360 },
    ] as const;
    const tool = (
      label: string,
      icon: ReactNode,
      command: ImageViewCommand,
      selected = false,
      disabled = !enabled,
    ) => (
      <button
        key={label}
        className={`glide-tool-btn${selected ? " active" : ""}`}
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={selected}
        disabled={disabled}
        onClick={() => send(command)}
      >
        {icon}
      </button>
    );
    const item = (
      label: string,
      icon: ReactNode,
      action: () => void,
      selected?: boolean,
      disabled = !enabled,
      rootAction = false,
    ) => (
      <button
        key={label}
        className="glide-menu-item"
        type="button"
        aria-label={label}
        role={selected === undefined ? "menuitem" : "menuitemradio"}
        {...(selected === undefined ? {} : { "aria-checked": selected })}
        disabled={disabled}
        onPointerEnter={
          rootAction ? (event) => hoverSubmenu(event, null) : undefined
        }
        onClick={action}
      >
        <span className="glide-menu-item-left">
          {icon}
          <span>{label}</span>
        </span>
        {selected ? (
          <IconCheck
            className="glide-menu-selection"
            size={15}
            stroke={1.8}
            aria-hidden="true"
          />
        ) : null}
      </button>
    );
    const toggleItem = (
      label: string,
      icon: ReactNode,
      checked: boolean,
      action: () => void,
      extension = false,
    ) => (
      <button
        className={
          extension
            ? "glide-menu-item glide-menu-item-extension"
            : "glide-menu-item"
        }
        type="button"
        role="menuitemcheckbox"
        aria-label={label}
        aria-checked={checked}
        disabled={!extension && !enabled}
        onPointerEnter={
          extension ? (event) => hoverSubmenu(event, null) : undefined
        }
        onClick={action}
      >
        <span className="glide-menu-item-left">
          {icon}
          <span>{label}</span>
        </span>
        {checked ? (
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
    );
    const group = (
      key: string,
      label: string,
      icon: ReactNode,
      children: ReactNode,
    ) => (
      <div
        className={`glide-menu-group${submenu === key ? " submenu-active" : ""}`}
        data-submenu={key}
        onPointerEnter={(event) => hoverSubmenu(event, key)}
      >
        <button
          className="glide-menu-item glide-submenu-toggle"
          type="button"
          role="menuitem"
          aria-haspopup="true"
          aria-label={label}
          aria-expanded={submenu === key}
          onClick={() => setSubmenu(submenu === key ? null : key)}
        >
          <span className="glide-menu-item-left">
            {icon}
            <span>{label}</span>
          </span>
          <IconChevronRight
            className="glide-menu-arrow"
            size={13}
            stroke={1.8}
            aria-hidden="true"
          />
        </button>
        {submenu === key ? (
          <fieldset className="glide-submenu" aria-label={label}>
            {children}
          </fieldset>
        ) : null}
      </div>
    );
    return (
      <>
        {snapshot.extensionOpen ? (
          <div
            className="glide-extension-toolbar"
            role="toolbar"
            aria-label={messages.zoom.title}
          >
            <div className="glide-tool-capsule">
              {tool(
                messages.zoom.out,
                <IconMinus size={18} stroke={1.8} aria-hidden="true" />,
                { type: "zoom-out", source: "button" },
              )}
              <button
                className="glide-tool-scale"
                type="button"
                aria-label={messages.zoom.reset}
                title={messages.zoom.reset}
                disabled={!enabled}
                onClick={() => send({ type: "reset-zoom", source: "button" })}
              >
                {view.zoom === null ? "—" : `${Math.round(view.zoom * 100)}%`}
              </button>
              {tool(
                messages.zoom.in,
                <IconPlus size={18} stroke={1.8} aria-hidden="true" />,
                { type: "zoom-in", source: "button" },
              )}
              {tool(
                view.locked ? messages.zoom.unlock : messages.zoom.lock,
                view.locked ? (
                  <IconLock size={18} stroke={1.8} aria-hidden="true" />
                ) : (
                  <IconLockOpen size={18} stroke={1.8} aria-hidden="true" />
                ),
                { type: "toggle-zoom-lock", source: "button" },
                view.locked,
              )}
            </div>
            <div className="glide-tool-capsule">
              {rotations.map(({ rotation, label, Icon }) =>
                tool(
                  label,
                  <Icon size={18} stroke={1.8} aria-hidden="true" />,
                  { type: "set-rotation", rotation, source: "button" },
                  view.rotation === rotation,
                ),
              )}
            </div>
            <div className="glide-tool-capsule">
              {modes.map(({ mode, label, Icon }) =>
                tool(
                  label,
                  <Icon size={18} stroke={1.8} aria-hidden="true" />,
                  { type: "set-view-mode", mode, source: "button" },
                  view.mode === mode,
                  snapshot.status !== "open" ||
                    (mode === "original" && !enabled),
                ),
              )}
            </div>
          </div>
        ) : null}
        <button
          ref={toggle}
          className={`glide-tool-btn glide-menu-toggle${open ? " active" : ""}`}
          type="button"
          title={messages.toolbar.menu}
          aria-label={messages.toolbar.menu}
          aria-expanded={open}
          disabled={snapshot.status !== "open"}
          onClick={() => {
            setOpen(!open);
            setSubmenu(null);
          }}
        >
          <IconDots size={20} stroke={1.8} aria-hidden="true" />
        </button>
        {open ? (
          <div
            className="glide-menu-wrapper"
            ref={menu}
            data-glide-keyboard-owner
          >
            <div
              className="glide-menu-panel"
              role="menu"
              aria-label={messages.toolbar.menu}
              onKeyDown={handleMenuKey}
            >
              {group(
                "slideshow",
                messages.slideshow.settings,
                <IconSlideshow size={16} stroke={1.8} aria-hidden="true" />,
                <SlideshowSettings
                  session={session}
                  snapshot={snapshot}
                  locale={locale}
                />,
              )}
              {group(
                "view",
                messages.viewMode.title,
                <IconAspectRatio size={16} stroke={1.8} aria-hidden="true" />,
                modes.map(({ mode, label, Icon }) =>
                  item(
                    label,
                    <Icon size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "set-view-mode", mode, source: "menu" }),
                    view.mode === mode,
                    snapshot.status !== "open" ||
                      (mode === "original" && !enabled),
                  ),
                ),
              )}
              {group(
                "zoom",
                messages.zoom.title,
                <IconZoomIn size={16} stroke={1.8} aria-hidden="true" />,
                <>
                  {item(
                    messages.zoom.in,
                    <IconZoomIn size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "zoom-in", source: "menu" }),
                  )}
                  {item(
                    messages.zoom.out,
                    <IconZoomOut size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "zoom-out", source: "menu" }),
                  )}
                  {item(
                    messages.viewMode.originalSize,
                    <IconZoomReset size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "actual-size", source: "menu" }),
                  )}
                  <div className="glide-menu-divider" />
                  {toggleItem(
                    messages.zoom.lock,
                    <IconLock size={16} stroke={1.8} aria-hidden="true" />,
                    view.locked,
                    () => send({ type: "toggle-zoom-lock", source: "menu" }),
                  )}
                </>,
              )}
              {group(
                "rotation",
                messages.rotation.title,
                <IconRotateClockwise2
                  size={16}
                  stroke={1.8}
                  aria-hidden="true"
                />,
                rotations.map(({ rotation, label, Icon }) =>
                  item(
                    label,
                    <Icon size={16} stroke={1.8} aria-hidden="true" />,
                    () =>
                      send({ type: "set-rotation", rotation, source: "menu" }),
                    view.rotation === rotation,
                  ),
                ),
              )}
              {toggleItem(
                messages.toolbar.showExtension,
                <IconAdjustmentsHorizontal
                  size={16}
                  stroke={1.8}
                  aria-hidden="true"
                />,
                snapshot.extensionOpen,
                () =>
                  session.dispatch({
                    type: "toggle-extension",
                    source: "menu",
                  }),
                true,
              )}
              <div className="glide-menu-divider" />
              {item(
                messages.download.original,
                <IconDownload size={16} stroke={1.8} aria-hidden="true" />,
                () =>
                  session.dispatch({
                    type: "download-original",
                    source: "menu",
                  }),
                undefined,
                snapshot.status !== "open" ||
                  !primaryFileDownload(snapshot.image),
                true,
              )}
            </div>
          </div>
        ) : null}
        <button
          className={`glide-tool-btn${snapshot.slideshow.playing ? " active" : ""}`}
          type="button"
          aria-label={
            snapshot.slideshow.playing
              ? messages.slideshow.stop
              : messages.slideshow.play
          }
          title={
            snapshot.slideshow.playing
              ? messages.slideshow.stop
              : messages.slideshow.play
          }
          aria-pressed={snapshot.slideshow.playing}
          disabled={
            snapshot.status !== "open" ||
            snapshot.totalCount < 2 ||
            positionBlocked(snapshot)
          }
          onClick={() =>
            session.dispatch({ type: "toggle-slideshow", source: "button" })
          }
        >
          {snapshot.slideshow.playing ? (
            <IconPlayerPauseFilled size={20} aria-hidden="true" />
          ) : (
            <IconPlayerPlayFilled size={20} aria-hidden="true" />
          )}
        </button>
        <button
          className={`glide-tool-btn glide-fullscreen-btn${snapshot.browserActions.fullscreen ? " active" : ""}`}
          type="button"
          title={
            snapshot.browserActions.fullscreen
              ? messages.fullscreen.exit
              : messages.fullscreen.enter
          }
          aria-label={
            snapshot.browserActions.fullscreen
              ? messages.fullscreen.exit
              : messages.fullscreen.enter
          }
          aria-pressed={snapshot.browserActions.fullscreen}
          disabled={snapshot.status !== "open"}
          onClick={() =>
            session.dispatch({ type: "toggle-fullscreen", source: "button" })
          }
        >
          {snapshot.browserActions.fullscreen ? (
            <IconMinimize size={20} stroke={1.8} aria-hidden="true" />
          ) : (
            <IconMaximize size={20} stroke={1.8} aria-hidden="true" />
          )}
        </button>
      </>
    );
  };
}
