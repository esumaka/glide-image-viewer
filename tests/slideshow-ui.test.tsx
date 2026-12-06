import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createImageControls } from "../src/ui/image-controls";
import { createViewerController } from "../src/viewer-session";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([
  [
    "zh-CN",
    "播放幻灯片 (Space)",
    "幻灯片设置",
    "播放间隔 (1–60秒)",
    "循环播放",
    "随机播放",
  ],
  [
    "zh-TW",
    "播放幻燈片 (Space)",
    "幻燈片設定",
    "播放間隔 (1–60秒)",
    "循環播放",
    "隨機播放",
  ],
  [
    "fr",
    "Play slideshow (Space)",
    "Slideshow settings",
    "Slide interval (1–60s)",
    "Loop playback",
    "Shuffle",
  ],
] as const)("offers working slideshow controls in %s", async (locale, play, settings, interval, loop, random) => {
  const Controls = createImageControls({ React });
  const opened = createViewerController({ acquire: () => () => {} }).open(
    {
      listId: "slideshow-ui",
      generation: 1,
      kind: "images",
      totalCount: 2,
      variables: { filter: { page: 1, per_page: 50 }, image_filter: {} },
      images: [
        { id: "a", paths: {} },
        { id: "b", paths: {} },
      ],
    },
    "a",
  ).session;
  if (!opened) throw new Error("Viewer session did not open");
  const session = opened;
  function App() {
    const snapshot = React.useSyncExternalStore(
      session.subscribe,
      session.getSnapshot,
    );
    return <Controls session={session} snapshot={snapshot} locale={locale} />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const click = async (selector: string) => {
    const button = container.querySelector(selector);
    expect(button).not.toBeNull();
    await act(async () =>
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
  };
  try {
    await act(async () => root.render(<App />));
    await click(`button[aria-label="${play}"]`);
    expect(session.getSnapshot().slideshow.playing).toBe(true);
    await click(".glide-menu-toggle");
    expect(
      container
        .querySelector(".glide-menu-item-extension")
        ?.getAttribute("role"),
    ).toBe("menuitemcheckbox");
    await click(`button[aria-label="${settings}"]`);
    await click(`button[aria-label="${loop}"]`);
    expect(session.getSnapshot().slideshow.loop).toBe(true);
    expect(
      container
        .querySelector(`button[aria-label="${loop}"]`)
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      container
        .querySelector(`button[aria-label="${random}"]`)
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    await click(`button[aria-label="${random}"]`);
    expect(session.getSnapshot().slideshow.random).toBe(true);
    expect(
      container
        .querySelector(`button[aria-label="${random}"]`)
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    await click(`button[aria-label="${interval}"]`);
    const input = container.querySelector<HTMLInputElement>(
      ".glide-stepper-input",
    );
    expect(input?.maxLength).toBe(2);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "99");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      input?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(session.getSnapshot().slideshow.delay).toBe(60);
    expect(container.querySelector(".glide-stepper-value")?.textContent).toBe(
      "60s",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    session.close("unmount");
  }
});
