import { createBrowserLease } from "./host/browser";
import { createHostDataBoundary } from "./host/data";
import { createBrowserImageMotionBoundary } from "./host/image-motion";
import { installImageViewer } from "./host/install";
import { createBrowserThumbnailBoundary } from "./host/thumbnail";
import type { StashPluginApi } from "./host/types";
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
