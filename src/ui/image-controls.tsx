import IconArrowAutofitHeight from "@tabler/icons-react/dist/esm/icons/IconArrowAutofitHeight.mjs";
import IconArrowAutofitWidth from "@tabler/icons-react/dist/esm/icons/IconArrowAutofitWidth.mjs";
import IconAspectRatio from "@tabler/icons-react/dist/esm/icons/IconAspectRatio.mjs";
import IconCheck from "@tabler/icons-react/dist/esm/icons/IconCheck.mjs";
import IconChevronRight from "@tabler/icons-react/dist/esm/icons/IconChevronRight.mjs";
import IconCircleOff from "@tabler/icons-react/dist/esm/icons/IconCircleOff.mjs";
import IconDotsVertical from "@tabler/icons-react/dist/esm/icons/IconDotsVertical.mjs";
import IconDownload from "@tabler/icons-react/dist/esm/icons/IconDownload.mjs";
import IconLayoutNavbar from "@tabler/icons-react/dist/esm/icons/IconLayoutNavbar.mjs";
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
import type { ReactNode } from "react";
import type { StashPluginApi } from "../host/types";
import type { ImageViewCommand, ImageViewSnapshot } from "../image-view";
import type { ViewerSession, ViewerSnapshot } from "../viewer-session";
import { messagesFor } from "./messages";
import { createSlideshowSettings } from "./slideshow-settings";

export function imageViewFeedback(
  view: ImageViewSnapshot,
  messages: ReturnType<typeof messagesFor>,
) {
  const action = view.feedback;
  if (!action) return null;
  if (action.type === "zoom") return `${Math.round(action.zoom * 100)}%`;
  if (action.type === "lock")
    return action.locked ? messages.zoomLocked : messages.zoomUnlocked;
  if (action.type === "rotation")
    return {
      0: messages.noRotation,
      [-90]: messages.rotateLeft,
      90: messages.rotateRight,
      180: messages.rotateHalf,
    }[action.rotation];
  return {
    "fit-window": messages.fitWindow,
    "fit-width": messages.fitWidth,
    "fit-height": messages.fitHeight,
    original: messages.originalSize,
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
    const messages = messagesFor(locale);
    const view = snapshot.view;
    const enabled = snapshot.status === "open" && view.enabled;
    const [open, setOpen] = React.useState(false);
    const [submenu, setSubmenu] = React.useState<string | null>(null);
    const menu = React.useRef<HTMLDivElement>(null);
    const toggle = React.useRef<HTMLButtonElement>(null);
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
    const send = (command: ImageViewCommand) => session.dispatch(command);
    const modes = [
      { mode: "fit-window", label: messages.fitWindow, Icon: IconAspectRatio },
      {
        mode: "fit-width",
        label: messages.fitWidth,
        Icon: IconArrowAutofitWidth,
      },
      {
        mode: "fit-height",
        label: messages.fitHeight,
        Icon: IconArrowAutofitHeight,
      },
      { mode: "original", label: messages.originalSize, Icon: IconZoomReset },
    ] as const;
    const rotations = [
      { rotation: 0, label: messages.noRotation, Icon: IconCircleOff },
      { rotation: -90, label: messages.rotateLeft, Icon: IconRotate2 },
      { rotation: 90, label: messages.rotateRight, Icon: IconRotateClockwise2 },
      { rotation: 180, label: messages.rotateHalf, Icon: IconRotate360 },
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
    ) => (
      <button
        key={label}
        className="glide-menu-item"
        type="button"
        aria-label={label}
        role={selected === undefined ? "menuitem" : "menuitemradio"}
        {...(selected === undefined ? {} : { "aria-checked": selected })}
        disabled={disabled}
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
    const group = (
      key: string,
      label: string,
      icon: ReactNode,
      children: ReactNode,
    ) => (
      <div
        className={`glide-menu-group${submenu === key ? " submenu-active" : ""}`}
        onPointerEnter={(event) => {
          if (
            event.pointerType === "mouse" &&
            (menu.current?.getBoundingClientRect().width ?? 0) >= 399
          )
            setSubmenu(key);
        }}
      >
        <button
          className="glide-menu-item glide-submenu-toggle"
          type="button"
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
            size={14}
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
            aria-label={messages.zoom}
          >
            <div className="glide-tool-capsule">
              {tool(
                messages.zoomOut,
                <IconMinus size={18} stroke={1.8} aria-hidden="true" />,
                { type: "zoom-out", source: "button" },
              )}
              <button
                className="glide-tool-scale"
                type="button"
                aria-label={messages.resetZoom}
                title={messages.resetZoom}
                disabled={!enabled}
                onClick={() => send({ type: "reset-zoom", source: "button" })}
              >
                {view.zoom === null ? "—" : `${Math.round(view.zoom * 100)}%`}
              </button>
              {tool(
                messages.zoomIn,
                <IconPlus size={18} stroke={1.8} aria-hidden="true" />,
                { type: "zoom-in", source: "button" },
              )}
              {tool(
                view.locked ? messages.unlockZoom : messages.lockZoom,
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
          title={messages.menu}
          aria-label={messages.menu}
          aria-expanded={open}
          disabled={snapshot.status !== "open"}
          onClick={() => {
            setOpen(!open);
            setSubmenu(null);
          }}
        >
          <IconDotsVertical size={20} stroke={1.8} aria-hidden="true" />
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
              aria-label={messages.menu}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpen(false);
                }
              }}
            >
              {group(
                "slideshow",
                messages.slideshowSettings,
                <IconSlideshow size={16} stroke={1.8} aria-hidden="true" />,
                <SlideshowSettings
                  session={session}
                  snapshot={snapshot}
                  locale={locale}
                />,
              )}
              <div className="glide-menu-divider" />
              {group(
                "view",
                messages.viewMode,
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
                messages.zoom,
                <IconZoomIn size={16} stroke={1.8} aria-hidden="true" />,
                <>
                  {item(
                    messages.zoomIn,
                    <IconZoomIn size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "zoom-in", source: "menu" }),
                  )}
                  {item(
                    messages.zoomOut,
                    <IconZoomOut size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "zoom-out", source: "menu" }),
                  )}
                  {item(
                    messages.originalSize,
                    <IconZoomReset size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "actual-size", source: "menu" }),
                  )}
                  <div className="glide-menu-divider" />
                  {item(
                    messages.lockZoom,
                    <IconLock size={16} stroke={1.8} aria-hidden="true" />,
                    () => send({ type: "toggle-zoom-lock", source: "menu" }),
                    view.locked,
                  )}
                </>,
              )}
              {group(
                "rotation",
                messages.rotation,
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
              <div className="glide-menu-divider" />
              <button
                className="glide-menu-item"
                type="button"
                role="menuitemcheckbox"
                aria-label={messages.showExtension}
                aria-checked={snapshot.extensionOpen}
                onClick={() =>
                  session.dispatch({ type: "toggle-extension", source: "menu" })
                }
              >
                <span className="glide-menu-item-left">
                  <IconLayoutNavbar size={16} stroke={1.8} aria-hidden="true" />
                  <span>{messages.showExtension}</span>
                </span>
                {snapshot.extensionOpen ? (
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
              <div className="glide-menu-divider" />
              {item(
                messages.download,
                <IconDownload size={16} stroke={1.8} aria-hidden="true" />,
                () =>
                  session.dispatch({
                    type: "download-original",
                    source: "menu",
                  }),
                undefined,
                snapshot.status !== "open" ||
                  !snapshot.image?.paths.image ||
                  !snapshot.image.visual_files?.[0],
              )}
            </div>
          </div>
        ) : null}
        <button
          className={`glide-tool-btn${snapshot.slideshow.playing ? " active" : ""}`}
          type="button"
          aria-label={
            snapshot.slideshow.playing
              ? messages.stopSlideshow
              : messages.playSlideshow
          }
          title={
            snapshot.slideshow.playing
              ? messages.stopSlideshow
              : messages.playSlideshow
          }
          aria-pressed={snapshot.slideshow.playing}
          disabled={snapshot.status !== "open" || snapshot.totalCount < 2}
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
              ? messages.exitFullscreen
              : messages.fullscreen
          }
          aria-label={
            snapshot.browserActions.fullscreen
              ? messages.exitFullscreen
              : messages.fullscreen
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
