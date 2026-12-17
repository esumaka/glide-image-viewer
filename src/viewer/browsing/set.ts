import type {
  MetadataFields,
  MetadataRead,
  MetadataWrites,
} from "../metadata-writes";
import type { EntrySnapshot, ViewerImage } from "../model";
import type { ImageDataBoundary } from "./boundary";
import { locateImage } from "./locate";
import { browsingWindow } from "./window";

export interface BrowsingSetSnapshot {
  readonly collectionVersion: number;
  readonly refreshing: boolean;
  readonly refreshFailed: boolean;
  readonly initialLoadFailed: boolean;
  readonly positionCheck: "pending" | "failed" | "retrying" | null;
  readonly entry: EntrySnapshot;
  readonly image: ViewerImage | null;
  readonly position: number;
  readonly totalCount: number;
  readonly totalCountKnown: boolean;
  readonly dataStatus: "ready" | "loading" | "failed" | "unavailable" | "empty";
  readonly metadataStatus: BrowsingSetSnapshot["dataStatus"];
  readonly dataRetrying: boolean;
  readonly positionValid: boolean;
  readonly notice:
    | "list-changed"
    | "invalid-position"
    | "wrap-start"
    | "wrap-end"
    | null;
  readonly resources: {
    readonly cachedRecords: number;
    readonly dataRequests: number;
    readonly queuedDataRequests: number;
    readonly metadataVersions: number;
  };
}

export type BrowsingSetCommand =
  | {
      readonly type: "retry-metadata";
      readonly source: "button";
    }
  | { readonly type: "retry-data"; readonly source: "button" }
  | { readonly type: "retry-position"; readonly source: "button" }
  | {
      readonly type: "next" | "previous";
      readonly source: "button" | "keyboard" | "wheel";
      readonly steps?: number;
    }
  | {
      readonly type: "jump";
      readonly position: number;
      readonly source: "position";
    };

export function positionBlocked(
  snapshot: Pick<BrowsingSetSnapshot, "positionCheck">,
) {
  return (
    snapshot.positionCheck === "failed" || snapshot.positionCheck === "retrying"
  );
}

interface CachedImage {
  readonly image: ViewerImage | null;
  readonly status: "ready" | "failed" | "unavailable" | "retrying";
  readonly version: number;
  readonly metadataFailed?: boolean;
  readonly fieldVersions?: Readonly<Record<string, number>>;
}
interface DataRequest {
  readonly abort: AbortController;
  readonly first: number;
  readonly last: number;
  readonly requestedAt: number;
  readonly page: number;
  readonly imageId?: string;
  selection: number;
  started: boolean;
  previewPending?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  read?: MetadataRead;
}

function readonlyCopy<T>(value: T): T {
  const copy: T = JSON.parse(JSON.stringify(value));
  function freeze(item: unknown): void {
    if (item && typeof item === "object") {
      for (const child of Object.values(item)) freeze(child);
      Object.freeze(item);
    }
  }
  freeze(copy);
  return copy;
}

export function createBrowsingSet(
  entry: EntrySnapshot,
  imageId: string,
  boundary?: ImageDataBoundary,
  prefetch = false,
  writes?: MetadataWrites,
) {
  const index = entry.images.findIndex((image) => image.id === imageId);
  const { page, per_page: perPage, sort } = entry.variables.filter;
  const offset = entry.imageOffset ?? 0;
  const targetPosition = entry.targetPosition;
  let position = targetPosition ?? (page - 1) * perPage + offset + index + 1;
  const explicitTarget = targetPosition !== undefined;
  let initialGalleryPage =
    explicitTarget &&
    !!entry.source?.galleryId &&
    entry.intent !== "image" &&
    entry.intent !== "image-preview" &&
    entry.intent !== "image-wall";
  if (
    (entry.verifyPosition && !boundary) ||
    (!explicitTarget && (index < 0 || !imageId)) ||
    (explicitTarget && (!boundary || position < 1)) ||
    !entry.listId ||
    !Number.isSafeInteger(entry.generation) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (entry.totalCount !== null &&
      (!Number.isSafeInteger(entry.totalCount) || entry.totalCount < 0)) ||
    !Number.isSafeInteger(position) ||
    (entry.totalCount !== null &&
      position > entry.totalCount &&
      entry.totalCount !== 0) ||
    entry.images.length + offset > perPage ||
    (!explicitTarget &&
      entry.images.filter((candidate) => candidate.id === imageId).length !==
        1) ||
    sort === "random" ||
    sort === "random_-1"
  )
    return null;

  const targetIndex = explicitTarget
    ? position - (page - 1) * perPage - offset - 1
    : index;
  const start = Math.max(
    0,
    Math.min(targetIndex - 500, entry.images.length - 1000),
  );
  let context = readonlyCopy({
    ...entry,
    images: [],
    imageOffset: offset + start,
  });
  const records = new Map<number, CachedImage>();
  const retained = writes?.retain();
  for (let at = start; at < Math.min(start + 1000, entry.images.length); at++) {
    const image = entry.images[at];
    if (image)
      records.set((page - 1) * perPage + offset + at + 1, {
        image: readonlyCopy(image),
        status: "ready",
        version: 0,
      });
  }
  const listeners = new Set<() => void>();
  const requests = new Map<string, DataRequest>();
  let metadataRequired = false;
  let visiblePositions: readonly number[] = [];
  let disposed = false;
  let stopped = false;
  let sequence = 0;
  let selection = 0;
  let selectionKind: "jump" | "step" = explicitTarget ? "jump" : "step";
  let acceptedTotal = 0;
  let locationRequest: AbortController | undefined;
  let locationTimer: ReturnType<typeof setTimeout> | undefined;
  // Beyond the initial page there is no local ID to look up. Apply these
  // steps to the last identifiable selection once its position is known.
  let pendingSteps: { from: number; delta: number } | undefined;
  let refreshRequest: AbortController | undefined;
  let refreshRead: MetadataRead | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshKey: string | undefined;
  let refreshEntry: EntrySnapshot | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let awaitingInitialPage =
    initialGalleryPage || (explicitTarget && !records.get(position)?.image);
  let snapshot: BrowsingSetSnapshot = Object.freeze({
    collectionVersion: 1,
    refreshing: false,
    refreshFailed: false,
    initialLoadFailed: false,
    positionCheck: entry.verifyPosition ? "pending" : null,
    entry: context,
    image: records.get(position)?.image ?? null,
    dataStatus: records.get(position)?.image ? "ready" : "loading",
    metadataStatus: "ready",
    dataRetrying: false,
    positionValid: true,
    notice: null,
    position,
    totalCount: entry.totalCount ?? position,
    totalCountKnown: entry.totalCount !== null,
    resources: counts(),
  });

  function counts() {
    const started = [...requests.values()].filter((request) => request.started);
    const running = started.reduce(
      (count, request) => count + 1 + Number(!!request.previewPending),
      0,
    );
    return Object.freeze({
      cachedRecords: records.size,
      dataRequests:
        running +
        Number(!!locationRequest) +
        Number(!!refreshRequest && !refreshRequest.signal.aborted),
      queuedDataRequests: requests.size - started.length,
      metadataVersions: writes?.versionCount() ?? 0,
    });
  }
  function trim() {
    const protectedPositions = new Set(
      browsingWindow(position, snapshot.totalCount, 25),
    );
    while (records.size > 1000) {
      const victim = [...records.keys()].find(
        (at) => !protectedPositions.has(at),
      );
      if (victim === undefined) break;
      records.delete(victim);
    }
  }
  function dataStatus(): BrowsingSetSnapshot["dataStatus"] {
    if (snapshot.refreshFailed) return "failed";
    if (snapshot.refreshing) return "loading";
    if (snapshot.totalCountKnown && snapshot.totalCount === 0) return "empty";
    const record = records.get(position);
    if (record?.status === "failed" || record?.status === "unavailable")
      return record.status;
    if (initialGalleryPage) return "loading";
    return !record?.image || (boundary && !complete(record.image))
      ? "loading"
      : "ready";
  }
  function complete(image?: ViewerImage | null) {
    return (
      !!image &&
      "thumbnail" in image.paths &&
      (!boundary?.mediaFields ||
        ("image" in image.paths && Array.isArray(image.visual_files)))
    );
  }
  function hasMetadata(image: ViewerImage) {
    return [
      "title",
      "code",
      "date",
      "photographer",
      "details",
      "urls",
      "rating100",
      "o_counter",
      "visual_files",
      "performers",
      "galleries",
      "studio",
      "tags",
    ].every((key) => key in image);
  }
  function metadataStatus(): BrowsingSetSnapshot["metadataStatus"] {
    if (snapshot.refreshing)
      return snapshot.refreshFailed ? "failed" : "loading";
    if (snapshot.totalCount === 0) return "empty";
    const record = records.get(position);
    if (record?.status === "unavailable") return "unavailable";
    if (record?.metadataFailed || record?.status === "failed") return "failed";
    return !metadataRequired ||
      !boundary ||
      (record?.image && hasMetadata(record.image))
      ? "ready"
      : "loading";
  }
  function publish() {
    trim();
    const status = dataStatus();
    if (status === "ready" || status === "empty") awaitingInitialPage = false;
    retained?.update(
      [...records.values()].flatMap((record) =>
        record.image ? [record.image.id] : [],
      ),
    );
    snapshot = Object.freeze({
      ...snapshot,
      position,
      positionValid:
        snapshot.totalCountKnown &&
        snapshot.totalCount > 0 &&
        position <= snapshot.totalCount,
      dataStatus: status,
      initialLoadFailed: awaitingInitialPage && status === "failed",
      metadataStatus: metadataStatus(),
      dataRetrying: !stopped && records.get(position)?.status === "retrying",
      entry: Object.freeze({
        ...context,
        images: Object.freeze(
          [...records.values()].flatMap((record) =>
            record.image ? [record.image] : [],
          ),
        ),
      }),
      resources: counts(),
    });
    for (const listener of listeners) listener();
  }
  function notify(notice: BrowsingSetSnapshot["notice"]) {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    noticeTimer = undefined;
    snapshot = Object.freeze({ ...snapshot, notice });
    if (notice)
      noticeTimer = setTimeout(() => {
        noticeTimer = undefined;
        snapshot = Object.freeze({ ...snapshot, notice: null });
        publish();
      }, 1500);
  }
  function cancel(key: string, request: DataRequest) {
    requests.delete(key);
    if (request.timer !== undefined) clearTimeout(request.timer);
    request.abort.abort();
    request.read?.release();
  }
  function cancelOutsideRange() {
    const required = [
      ...visiblePositions,
      ...(prefetch
        ? browsingWindow(position, snapshot.totalCount, 25)
        : [position]),
    ];
    for (const [key, request] of requests) {
      const outsideWindow =
        !visiblePositions.some(
          (at) => at >= request.first && at <= request.last,
        ) &&
        (prefetch
          ? !required.some((at) => at >= request.first && at <= request.last)
          : request.last < position - 25 || request.first > position + 25);
      const queuedForAnotherPosition =
        !prefetch &&
        !request.started &&
        (position < request.first || position > request.last);
      if (outsideWindow || queuedForAnotherPosition) cancel(key, request);
    }
  }
  function markFailed(request: DataRequest) {
    const at = request.imageId
      ? request.requestedAt
      : position >= request.first && position <= request.last
        ? position
        : request.requestedAt;
    const record = records.get(at);
    if (record?.image && complete(record.image))
      records.set(at, { ...record, metadataFailed: true });
    if (initialGalleryPage || !record?.image || !complete(record.image))
      records.set(at, {
        image: record?.image ?? null,
        status: "failed",
        version: record?.version ?? 0,
      });
  }
  function merge(
    at: number,
    value: ViewerImage,
    order: number,
    read?: MetadataRead,
    synchronized?: MetadataFields[],
  ) {
    const previous = records.get(at);
    if (previous?.image && previous.image.id !== value.id) return;
    const update = readonlyCopy(
      read && writes ? writes.filterRead(value, read) : value,
    );
    const accepted: Partial<ViewerImage> = {};
    const merged: Record<string, unknown> = { ...previous?.image };
    const versions: Record<string, number> = { ...previous?.fieldVersions };
    for (const [field, incoming] of Object.entries(update)) {
      if (field === "paths") {
        const paths = { ...previous?.image?.paths };
        for (const [name, path] of Object.entries(update.paths)) {
          const key = `paths.${name}`;
          if ((versions[key] ?? 0) <= order) {
            Object.assign(paths, { [name]: path });
            versions[key] = order;
          }
        }
        merged.paths = Object.freeze(paths);
      } else if ((versions[field] ?? 0) <= order) {
        merged[field] = incoming;
        versions[field] = order;
        if (field === "rating100" || field === "o_counter")
          Object.assign(accepted, { [field]: incoming });
      }
    }
    records.set(at, {
      // Incoming fields and retained descendants are already immutable.
      image: Object.freeze(merged as unknown as ViewerImage),
      status: previous?.status === "unavailable" ? "unavailable" : "ready",
      version: Math.max(previous?.version ?? 0, order),
      fieldVersions: versions,
    });
    if (read && Object.keys(accepted).length) {
      const fields = { id: value.id, ...accepted };
      if (synchronized) synchronized.push(fields);
      else writes?.synchronizeReads([fields]);
    }
  }
  function ensureAt(at: number) {
    if (
      stopped ||
      disposed ||
      snapshot.totalCount === 0 ||
      at > snapshot.totalCount
    )
      return;
    const record = records.get(at);
    if (record?.status === "failed" || record?.status === "unavailable") return;
    const existing = record?.image;
    // Provisional offsets must not be mixed with authoritative page reads.
    if (snapshot.positionCheck && (!existing || at !== position)) return;
    const initialPage = initialGalleryPage && at === targetPosition;
    if (
      !initialPage &&
      existing &&
      (complete(existing) || !boundary) &&
      (at !== position ||
        !metadataRequired ||
        !boundary ||
        hasMetadata(existing) ||
        record?.metadataFailed)
    )
      return;
    if (!boundary) {
      records.set(at, { image: null, status: "failed", version: 0 });
      return;
    }
    const requestedPage = Math.floor((at - 1) / 50) + 1;
    const fetchImage = initialPage ? undefined : existing;
    const key = fetchImage ? `image:${fetchImage.id}` : `page:${requestedPage}`;
    const pending = requests.get(key);
    if (pending) {
      if (at === position) pending.selection = selection;
      return;
    }
    requests.set(key, {
      abort: new AbortController(),
      first: fetchImage ? at : (requestedPage - 1) * 50 + 1,
      last: fetchImage ? at : requestedPage * 50,
      requestedAt: at,
      page: requestedPage,
      imageId: fetchImage?.id,
      selection,
      started: false,
    });
  }
  function ensure() {
    if (snapshot.refreshing) return;
    const required =
      prefetch && boundary
        ? browsingWindow(position, snapshot.totalCount, 25)
        : [position];
    for (const at of new Set([...required, ...visiblePositions])) ensureAt(at);
    pump();
    publish();
  }
  function pump() {
    if (stopped || disposed) return;
    while (counts().dataRequests < 2) {
      const next = [...requests]
        .filter(([, request]) => !request.started)
        .sort(([, a], [, b]) => {
          const distance = (request: DataRequest) => {
            const direct = Math.max(
              request.first - position,
              position - request.last,
              0,
            );
            return prefetch
              ? Math.min(
                  direct,
                  Math.abs(position + snapshot.totalCount - request.last),
                  Math.abs(request.first + snapshot.totalCount - position),
                )
              : direct;
          };
          return distance(a) - distance(b);
        })[0];
      if (!next) return;
      if (counts().dataRequests + (needsPreview(next[1]) ? 2 : 1) > 2) return;
      next[1].started = true;
      void run(next[0], next[1]);
    }
  }
  function needsPreview(request: DataRequest) {
    return (
      initialGalleryPage &&
      request.requestedAt === targetPosition &&
      !!context.source?.galleryId &&
      !!boundary?.galleryImage &&
      !records.get(request.requestedAt)?.image
    );
  }
  function acceptTotal(count: number, order: number, request: DataRequest) {
    if (order <= acceptedTotal) return false;
    acceptedTotal = order;
    snapshot = Object.freeze({
      ...snapshot,
      totalCount: count,
      totalCountKnown: true,
    });
    if (position > count) {
      notify("list-changed");
      if (
        request.selection === selection &&
        selectionKind === "jump" &&
        count > 0
      )
        position = count;
    }
    if (count === 0) {
      if (explicitTarget) position = 0;
      records.clear();
      for (const [key, other] of requests)
        if (other !== request) cancel(key, other);
    }
    return true;
  }
  async function run(key: string, request: DataRequest) {
    if (!boundary) return;
    const order = ++sequence;
    request.read = writes?.beginRead();
    const valid = () =>
      !disposed &&
      !stopped &&
      !request.abort.signal.aborted &&
      requests.get(key) === request;
    request.timer = setTimeout(() => {
      if (!valid()) return;
      markFailed(request);
      cancel(key, request);
      pump();
      publish();
    }, 30_000);
    let followup = false;
    try {
      if (request.imageId) {
        const response = await boundary.image(
          request.imageId,
          request.abort.signal,
        );
        if (!valid()) return;
        if (
          response &&
          (response.id !== request.imageId || !complete(response))
        )
          throw new Error(
            "The image response is incomplete or has an unexpected ID.",
          );
        for (const [at, record] of records) {
          if (record.image?.id !== request.imageId) continue;
          if (response) {
            merge(at, response, order, request.read);
            if (metadataRequired && !hasMetadata(response)) {
              const accepted = records.get(at);
              if (accepted)
                records.set(at, { ...accepted, metadataFailed: true });
            }
          } else
            records.set(at, {
              ...record,
              status: "unavailable",
              version: order,
            });
        }
      } else {
        if (
          needsPreview(request) &&
          context.source?.galleryId &&
          boundary.galleryImage
        ) {
          request.previewPending = true;
          void boundary
            .galleryImage(
              context.source.galleryId,
              request.requestedAt - 1,
              request.abort.signal,
            )
            .then((image) => {
              if (
                !valid() ||
                !initialGalleryPage ||
                !image ||
                records.get(request.requestedAt)?.image
              )
                return;
              merge(request.requestedAt, image, order, request.read);
              snapshot = Object.freeze({
                ...snapshot,
                image: records.get(position)?.image ?? null,
              });
              publish();
            })
            .catch(() => {
              /* The effective page remains authoritative when preview lookup fails. */
            })
            .finally(() => {
              request.previewPending = false;
              if (valid()) {
                pump();
                publish();
              }
            });
        }
        const response = await boundary.page(
          {
            ...context.variables,
            filter: {
              ...context.variables.filter,
              page: request.page,
              per_page: 50,
            },
          },
          request.abort.signal,
        );
        if (!valid()) return;
        if (
          !Number.isSafeInteger(response.totalCount) ||
          response.totalCount < 0 ||
          response.images.length > 50
        )
          throw new Error("The image page response is invalid.");
        const synchronized: MetadataFields[] = [];
        if (initialGalleryPage && request.requestedAt === targetPosition) {
          for (let at = request.first; at <= request.last; at++)
            records.delete(at);
          initialGalleryPage = false;
        }
        response.images.forEach((value, index) => {
          const at = (request.page - 1) * 50 + index + 1;
          if (at <= response.totalCount)
            merge(at, value, order, request.read, synchronized);
        });
        writes?.synchronizeReads(synchronized);
        const previousPosition = position;
        acceptTotal(response.totalCount, order, request);
        followup =
          position !== previousPosition && !records.get(position)?.image;
        if (
          position >= request.first &&
          position <= request.last &&
          position <= snapshot.totalCount
        ) {
          if (!records.get(position)?.image) markFailed(request);
          else if (
            !complete(records.get(position)?.image) ||
            (metadataRequired &&
              !hasMetadata(records.get(position)?.image as ViewerImage))
          )
            followup = true;
        }
      }
      snapshot = Object.freeze({
        ...snapshot,
        image:
          snapshot.totalCount === 0
            ? null
            : (records.get(position)?.image ??
              (position > snapshot.totalCount ? snapshot.image : null)),
      });
    } catch {
      if (valid()) markFailed(request);
    } finally {
      if (requests.get(key) === request) {
        if (request.previewPending) request.abort.abort();
        if (request.timer !== undefined) clearTimeout(request.timer);
        requests.delete(key);
        cancelOutsideRange();
        if (followup) ensureAt(position);
        if (prefetch) {
          for (const at of browsingWindow(position, snapshot.totalCount, 25))
            if (records.get(at)?.image) ensureAt(at);
        }
        pump();
        publish();
      }
      request.read?.release();
    }
  }

  function cancelLocation() {
    locationRequest?.abort();
    locationRequest = undefined;
    pendingSteps = undefined;
    clearTimeout(locationTimer);
  }

  function checkPosition() {
    if (!boundary || stopped || disposed || locationRequest) return;
    const abort = new AbortController();
    locationRequest = abort;
    const fail = () => {
      if (abort.signal.aborted) return;
      position = pendingSteps?.from ?? position;
      cancelLocation();
      snapshot = Object.freeze({
        ...snapshot,
        image: records.get(position)?.image ?? null,
        positionCheck: "failed",
      });
      pump();
      publish();
    };
    locationTimer = setTimeout(fail, 30_000);
    void locateImage(
      boundary,
      context.variables,
      position,
      () => records.get(pendingSteps?.from ?? position)?.image?.id,
      abort.signal,
    ).then((result) => {
      if (abort.signal.aborted) return;
      const selected = records.get(pendingSteps?.from ?? position);
      if (!result || !selected || selected.image?.id !== result.id) {
        fail();
        return;
      }
      const delta = pendingSteps?.delta ?? 0;
      cancelLocation();
      // Only the selected ID is confirmed. Let normal reads repopulate
      // its neighbors without resetting the current media or view.
      records.clear();
      position =
        ((((result.position - 1 + delta) % result.total) + result.total) %
          result.total) +
        1;
      records.set(result.position, selected);
      snapshot = Object.freeze({
        ...snapshot,
        image: records.get(position)?.image ?? null,
        positionCheck: null,
        totalCount: result.total,
      });
      cancelOutsideRange();
      ensure();
    }, fail);
  }

  publish();
  function stop() {
    if (stopped) return;
    stopped = true;
    cancelLocation();
    refreshRequest?.abort();
    refreshRead?.release();
    clearTimeout(refreshTimer);
    clearTimeout(noticeTimer);
    for (const [key, request] of requests) cancel(key, request);
    publish();
  }
  return {
    refresh(
      next: EntrySnapshot,
      key: string,
      retry = false,
    ): "accepted" | "ignored" | "invalid" {
      if (disposed || stopped || !boundary || next.listId !== context.listId)
        return "invalid";
      if (!retry && key === refreshKey) return "ignored";
      refreshKey = key;
      cancelLocation();
      refreshEntry = readonlyCopy({ ...next, images: [] });
      refreshRequest?.abort();
      refreshRead?.release();
      clearTimeout(refreshTimer);
      for (const [requestKey, request] of requests) cancel(requestKey, request);
      records.clear();
      initialGalleryPage = false;
      const abort = new AbortController();
      refreshRequest = abort;
      const version = snapshot.collectionVersion + 1;
      context = readonlyCopy({ ...next, images: [], imageOffset: 0 });
      snapshot = Object.freeze({
        ...snapshot,
        collectionVersion: version,
        positionCheck: null,
        refreshing: true,
        refreshFailed: false,
      });
      publish();
      const read = writes?.beginRead();
      refreshRead = read;
      const valid = () =>
        !disposed &&
        !stopped &&
        !abort.signal.aborted &&
        refreshRequest === abort;
      const fail = () => {
        if (!valid()) return;
        abort.abort();
        clearTimeout(refreshTimer);
        read?.release();
        records.clear();
        snapshot = Object.freeze({ ...snapshot, refreshFailed: true });
        publish();
      };
      refreshTimer = setTimeout(fail, 30_000);
      void (async () => {
        try {
          let target = Math.max(1, position);
          let page = Math.floor((target - 1) / 50) + 1;
          let response: Awaited<ReturnType<ImageDataBoundary["page"]>>;
          // Each follow-up moves to a strictly lower page, bounded by the timeout.
          for (;;) {
            response = await boundary.page(
              {
                ...context.variables,
                filter: { ...context.variables.filter, page, per_page: 50 },
              },
              abort.signal,
            );
            if (!valid()) return;
            if (
              !Number.isSafeInteger(response.totalCount) ||
              response.totalCount < 0 ||
              response.images.length > 50
            )
              throw new Error("The refreshed image page is invalid.");
            target =
              response.totalCount === 0
                ? 0
                : Math.min(target, response.totalCount);
            const finalPage = Math.floor((Math.max(1, target) - 1) / 50) + 1;
            if (!target || finalPage === page) break;
            page = finalPage;
          }
          const order = ++sequence;
          const synchronized: MetadataFields[] = [];
          response.images.forEach((image, index) => {
            const at = (page - 1) * 50 + index + 1;
            if (at <= response.totalCount)
              merge(at, image, order, read, synchronized);
          });
          if (target && !records.get(target)?.image)
            throw new Error("The refreshed position is missing.");
          writes?.synchronizeReads(synchronized);
          position = target;
          acceptedTotal = order;
          snapshot = Object.freeze({
            ...snapshot,
            totalCount: response.totalCount,
            totalCountKnown: true,
            refreshing: false,
            refreshFailed: false,
            image: records.get(position)?.image ?? null,
            notice: null,
          });
          clearTimeout(refreshTimer);
          refreshRequest = undefined;
          publish();
          ensure();
        } catch {
          fail();
        } finally {
          read?.release();
        }
      })();
      return "accepted";
    },
    getSnapshot: () => snapshot,
    imageAt: (at: number) => records.get(at)?.image ?? null,
    setVisiblePositions(positions: readonly number[]) {
      if (
        stopped ||
        disposed ||
        (positions.length === visiblePositions.length &&
          positions.every((at, index) => at === visiblePositions[index]))
      )
        return;
      visiblePositions = positions;
      cancelOutsideRange();
      ensure();
    },
    getMediaDemand() {
      const neighbors = browsingWindow(position, snapshot.totalCount, 25);
      const neighborPositions = new Set(neighbors);
      const at = (radius: number) =>
        (position > snapshot.totalCount &&
        snapshot.image &&
        snapshot.totalCount > 0
          ? [position]
          : radius === 25
            ? neighbors
            : browsingWindow(position, snapshot.totalCount, radius)
        ).flatMap((at, distance) => {
          const record = records.get(at);
          return record?.image && record.status !== "unavailable"
            ? [{ image: record.image, distance }]
            : [];
        });
      return {
        collectionVersion: snapshot.collectionVersion,
        current:
          snapshot.dataStatus === "empty" ||
          snapshot.dataStatus === "unavailable"
            ? null
            : snapshot.image,
        thumbnails: [
          ...at(25),
          ...visiblePositions
            .filter((value) => !neighborPositions.has(value))
            .flatMap((value) => {
              const record = records.get(value);
              return record?.image && record.status !== "unavailable"
                ? [
                    {
                      image: record.image,
                      distance: Math.abs(value - position),
                    },
                  ]
                : [];
            }),
        ],
        originals: at(1),
        cachedImages: [...records.values()].flatMap((record) =>
          record.image && record.status !== "unavailable" ? [record.image] : [],
        ),
      };
    },
    acceptMetadata(fields: MetadataFields) {
      if (stopped || disposed) return;
      for (const [at, record] of records) {
        if (record.image?.id === fields.id)
          merge(at, { paths: {}, ...fields }, ++sequence);
      }
      snapshot = Object.freeze({
        ...snapshot,
        image: snapshot.refreshing
          ? snapshot.image?.id === fields.id
            ? readonlyCopy({ ...snapshot.image, ...fields })
            : snapshot.image
          : (records.get(position)?.image ?? null),
      });
      publish();
    },
    start() {
      if (snapshot.positionCheck === "pending") checkPosition();
      ensure();
    },
    requireMetadata(required: boolean) {
      if (metadataRequired === required) return;
      metadataRequired = required;
      ensure();
    },
    stop,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select(command: BrowsingSetCommand): "accepted" | "ignored" | "invalid" {
      if (stopped || disposed) return "ignored";
      if (command.type === "retry-position") {
        if (snapshot.positionCheck !== "failed") return "ignored";
        snapshot = Object.freeze({ ...snapshot, positionCheck: "retrying" });
        checkPosition();
        publish();
        return "accepted";
      }
      if (snapshot.refreshing) {
        if (
          command.type === "retry-data" &&
          snapshot.refreshFailed &&
          refreshEntry &&
          refreshKey
        )
          return this.refresh(refreshEntry, refreshKey, true);
        return "ignored";
      }
      if (!snapshot.totalCountKnown && command.type !== "retry-data")
        return "ignored";
      if (command.type === "retry-metadata") {
        const failed = records.get(position);
        if (!failed?.metadataFailed && failed?.status !== "failed")
          return "ignored";
        records.set(position, {
          ...failed,
          metadataFailed: false,
          status: failed.status === "failed" ? "retrying" : failed.status,
        });
        ensure();
        return "accepted";
      }
      if (command.type === "retry-data") {
        const failed = records.get(position);
        if (failed?.status !== "failed") return "ignored";
        records.set(position, { ...failed, status: "retrying" });
        ensure();
        return "accepted";
      }
      if (positionBlocked(snapshot)) return "ignored";
      const steps = command.type === "jump" ? 1 : (command.steps ?? 1);
      if (!Number.isSafeInteger(steps) || steps < 1) return "invalid";
      const total = snapshot.totalCount;
      const direction = command.type === "next" ? 1 : -1;
      // Compute the position before the final step without loading intermediate images.
      // Preserve the notice produced by repeated single steps, including wraparound.
      const initial =
        position > total ? (direction > 0 ? 0 : total + 1) : position;
      const previous =
        steps === 1 || !total
          ? initial
          : ((((initial - 1 + direction * ((steps - 1) % total)) % total) +
              total) %
              total) +
            1;
      const target =
        command.type === "jump" ? command.position : previous + direction;
      if (
        command.type === "jump" &&
        (!Number.isSafeInteger(target) ||
          target < 1 ||
          target > snapshot.totalCount)
      ) {
        notify("invalid-position");
        publish();
        return "invalid";
      }
      if (
        snapshot.totalCount === 0 ||
        (snapshot.totalCount === 1 && position === 1)
      )
        return "ignored";
      selection++;
      selectionKind = command.type === "jump" ? "jump" : "step";
      notify(
        target > snapshot.totalCount
          ? "wrap-start"
          : target < 1
            ? "wrap-end"
            : null,
      );
      position =
        target > snapshot.totalCount
          ? 1
          : target < 1
            ? snapshot.totalCount
            : target;
      cancelOutsideRange();
      const cached = records.get(position);
      if (snapshot.positionCheck && command.type === "jump" && !cached?.image) {
        // An explicit jump to an uncached position supersedes the opening request.
        cancelLocation();
        records.clear();
        snapshot = Object.freeze({ ...snapshot, positionCheck: null });
      } else if (snapshot.positionCheck && !cached?.image) {
        pendingSteps = {
          from: pendingSteps?.from ?? initial,
          delta:
            ((pendingSteps?.delta ?? 0) + direction * (steps % total)) % total,
        };
      } else {
        pendingSteps = undefined;
      }
      if (cached) {
        records.delete(position);
        records.set(position, cached);
      }
      snapshot = Object.freeze({ ...snapshot, image: cached?.image ?? null });
      ensure();
      return "accepted";
    },
    dispose() {
      if (disposed) return;
      stop();
      disposed = true;
      clearTimeout(noticeTimer);
      for (const [key, request] of requests) cancel(key, request);
      records.clear();
      retained?.dispose();
      listeners.clear();
      snapshot = Object.freeze({
        ...snapshot,
        entry: Object.freeze({ ...context, images: Object.freeze([]) }),
        image: null,
        dataRetrying: false,
        resources: counts(),
      });
    },
  };
}
