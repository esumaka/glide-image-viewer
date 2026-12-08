import type { ViewerSession, ViewerSnapshot } from "../viewer-session";

const interval = 200;

function sameContent(a: ViewerSnapshot, b: ViewerSnapshot) {
  return (
    a.image === b.image &&
    a.metadataStatus === b.metadataStatus &&
    a.ratingEditable === b.ratingEditable &&
    a.oCountEditable === b.oCountEditable &&
    a.ratingWrite === b.ratingWrite &&
    a.oCountWrite === b.oCountWrite
  );
}

/** A trailing update always delivers the latest selection, even after input stops. */
export function createInformationUpdates(session: ViewerSession) {
  let snapshot = session.getSnapshot();
  let lastUpdate = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const update = () => {
    const next = session.getSnapshot();
    const immediate =
      next.status !== snapshot.status ||
      next.information.visible !== snapshot.information.visible;
    if (
      !immediate &&
      (!next.information.visible || sameContent(snapshot, next))
    ) {
      cancel();
      return;
    }
    const remaining = interval - (Date.now() - lastUpdate);
    if (!immediate && remaining > 0) {
      timer ??= setTimeout(() => {
        timer = undefined;
        update();
      }, remaining);
      return;
    }
    cancel();
    snapshot = next;
    lastUpdate = Date.now();
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!unsubscribe) unsubscribe = session.subscribe(update);
      update();
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        unsubscribe?.();
        unsubscribe = undefined;
        cancel();
      };
    },
  };
}
