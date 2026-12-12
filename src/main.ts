import { createBrowserLease } from "./host/browser/browser";
import { createBrowserImageMotionBoundary } from "./host/browser/image-motion";
import { createBrowserThumbnailBoundary } from "./host/browser/thumbnail";
import { createHostDataBoundary } from "./host/stash/data";
import { installImageViewer } from "./host/stash/install";
import type { StashPluginApi } from "./host/stash/types";
import "./style.scss";

declare global {
  var PluginApi: StashPluginApi;
}

const api = globalThis.PluginApi;
if (api?.React && typeof api.patch?.instead === "function") {
  installImageViewer(api, {
    ...createBrowserLease(document, api.Event),
    thumbnail: createBrowserThumbnailBoundary(document),
    data: createHostDataBoundary(api),
    motion: createBrowserImageMotionBoundary(document),
  });
}
