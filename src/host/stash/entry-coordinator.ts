import type { EntrySnapshot, ViewerImage } from "../../viewer/model";
import type { ViewerSession } from "../../viewer/session";

export type EntryStatus = "accepted" | "ignored" | "invalid";

export interface EntrySeed {
  readonly lifetime?: EntryLifetime;
  readonly source?: EntrySnapshot["source"];
  readonly listId: string;
  readonly kind: EntrySnapshot["kind"];
  readonly variables: EntrySnapshot["variables"];
  readonly totalCount: number | null;
  readonly images: readonly ViewerImage[];
  readonly imageId?: string;
  readonly imageOffset?: number;
  readonly verifyPosition?: boolean;
  readonly targetPosition?: number;
  readonly intent?: EntrySnapshot["intent"];
}

export interface EntryCoordinatorPort {
  readonly getCurrentEntry: () => EntrySnapshot | null;
  readonly open: (
    entry: EntrySnapshot,
    imageId: string,
  ) => { status: EntryStatus; session?: ViewerSession };
  readonly refresh: (entry: EntrySnapshot, changeKey: string) => EntryStatus;
  readonly closeEntry: (listId: string) => void;
}

export interface EntryCoordinator {
  readonly getCurrentEntry: () => EntrySnapshot | null;
  readonly register: (listId: string) => EntryLifetime;
  readonly registerAdapter: <Event>(
    adapter: EntryAdapter<Event>,
  ) => RegisteredEntryAdapter<Event>;
  readonly open: (seed: EntrySeed, fallback?: () => void) => EntryStatus;
  readonly refresh: (seed: EntrySeed, changeKey: string) => EntryStatus;
  readonly closeEntry: (listId: string) => void;
}

export interface EntryAdapter<Event> {
  readonly toSeed: (event: Event) => EntrySeed | null;
  readonly fallback: (event: Event) => void;
}

export interface RegisteredEntryAdapter<Event> {
  readonly open: (event: Event) => EntryStatus;
}

export interface EntryLifetime {
  readonly listId: string;
  readonly active: boolean;
  readonly activate: () => void;
  readonly close: () => void;
}

export const maxSeedImages = 1000;

function validVariables(variables: EntrySnapshot["variables"]): boolean {
  if (!variables || typeof variables !== "object") return false;
  const filter = variables.filter;
  if (!filter || typeof filter !== "object") return false;
  return (
    Number.isSafeInteger(filter.page) &&
    filter.page >= 1 &&
    Number.isSafeInteger(filter.per_page) &&
    filter.per_page >= 1
  );
}

function makeEntry(seed: EntrySeed): EntrySnapshot | null {
  if (
    !seed.listId ||
    !seed.kind ||
    !validVariables(seed.variables) ||
    (!Number.isInteger(seed.totalCount) && seed.totalCount !== null) ||
    !Array.isArray(seed.images) ||
    seed.images.length > maxSeedImages ||
    (seed.imageOffset !== undefined &&
      (!Number.isSafeInteger(seed.imageOffset) || seed.imageOffset < 0)) ||
    (seed.targetPosition !== undefined &&
      (!Number.isSafeInteger(seed.targetPosition) ||
        seed.targetPosition < 1)) ||
    (seed.source !== undefined && seed.source.scopeId !== seed.listId)
  )
    return null;
  return {
    source: seed.source,
    listId: seed.listId,
    generation: 1,
    kind: seed.kind,
    variables: seed.variables,
    totalCount: seed.totalCount,
    images: seed.images,
    imageOffset: seed.imageOffset,
    verifyPosition: seed.verifyPosition,
    targetPosition: seed.targetPosition,
    intent: seed.intent,
  };
}

export function seedFromEntry(
  entry: EntrySnapshot,
  imageId?: string,
  lifetime?: EntryLifetime,
): EntrySeed {
  return {
    lifetime,
    source: entry.source,
    listId: entry.listId,
    kind: entry.kind,
    variables: entry.variables,
    totalCount: entry.totalCount,
    images: entry.images,
    imageId,
    imageOffset: entry.imageOffset,
    verifyPosition: entry.verifyPosition,
    targetPosition: entry.targetPosition,
    intent: entry.intent,
  };
}

export function createEntryCoordinator(
  port: EntryCoordinatorPort,
): EntryCoordinator {
  function open(seed: EntrySeed, fallback?: () => void): EntryStatus {
    if (seed.lifetime && !seed.lifetime.active) return "ignored";
    const entry = makeEntry(seed);
    if (!entry) {
      fallback?.();
      return "invalid";
    }
    let status: EntryStatus;
    try {
      status = port.open(entry, seed.imageId ?? "").status;
    } catch {
      status = "invalid";
    }
    if (status === "invalid") fallback?.();
    return status;
  }

  function refresh(seed: EntrySeed, changeKey: string): EntryStatus {
    if (seed.lifetime && !seed.lifetime.active) return "ignored";
    const entry = makeEntry(seed);
    return entry ? port.refresh(entry, changeKey) : "invalid";
  }

  function register(listId: string): EntryLifetime {
    let active = true;
    return {
      listId,
      get active() {
        return active;
      },
      activate() {
        active = true;
      },
      close() {
        if (!active) return;
        active = false;
        port.closeEntry(listId);
      },
    };
  }

  function registerAdapter<Event>(
    adapter: EntryAdapter<Event>,
  ): RegisteredEntryAdapter<Event> {
    return {
      open(event) {
        const seed = adapter.toSeed(event);
        if (!seed) {
          adapter.fallback(event);
          return "invalid";
        }
        return open(seed, () => adapter.fallback(event));
      },
    };
  }

  return {
    getCurrentEntry: port.getCurrentEntry,
    register,
    registerAdapter,
    open,
    refresh,
    closeEntry(listId) {
      if (listId) port.closeEntry(listId);
    },
  };
}
