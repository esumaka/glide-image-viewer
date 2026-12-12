import type {
  FullscreenTarget,
  OriginalDownloadBoundary,
} from "../../viewer/browser-actions";

export function createBrowserFullscreenTarget(
  element: HTMLElement,
): FullscreenTarget {
  const document = element.ownerDocument;
  return {
    unavailableReason() {
      const policyDocument = document as Document & {
        permissionsPolicy?: { allowsFeature(feature: string): boolean };
        featurePolicy?: { allowsFeature(feature: string): boolean };
      };
      const policy =
        policyDocument.permissionsPolicy ?? policyDocument.featurePolicy;
      if (policy?.allowsFeature("fullscreen") === false)
        return "fullscreen-permission";
      if (typeof element.requestFullscreen !== "function")
        return "fullscreen-unsupported";
      if (document.fullscreenEnabled === false) return "fullscreen-unavailable";
      return null;
    },
    isFullscreen: () => document.fullscreenElement === element,
    ownsFullscreen: () =>
      document.fullscreenElement !== null &&
      element.contains(document.fullscreenElement),
    request: () => element.requestFullscreen(),
    exit: () => document.exitFullscreen(),
    subscribe(listener) {
      document.addEventListener("fullscreenchange", listener);
      return () => document.removeEventListener("fullscreenchange", listener);
    },
  };
}

export function createBrowserDownloadBoundary(
  document: Document,
): OriginalDownloadBoundary {
  return ({ url, filename }) => {
    const address = new URL(url, document.location.href);
    if (
      address.origin !== document.location.origin ||
      !["http:", "https:"].includes(address.protocol)
    )
      throw new Error(
        "The original file must use the authenticated Stash origin.",
      );
    const anchor = document.createElement("a");
    anchor.href = address.href;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
  };
}
