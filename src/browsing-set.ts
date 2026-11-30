import type { EntrySnapshot } from "./viewer-session";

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

export function createBrowsingSet(entry: EntrySnapshot, imageId: string) {
  const index = entry.images.findIndex((image) => image.id === imageId);
  const { page, per_page: perPage, sort } = entry.variables.filter;
  const offset = entry.imageOffset ?? 0;
  const position = (page - 1) * perPage + offset + index + 1;
  if (
    index < 0 ||
    !entry.listId ||
    !Number.isSafeInteger(entry.generation) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(perPage) ||
    perPage < 1 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(entry.totalCount) ||
    !Number.isSafeInteger(position) ||
    position > entry.totalCount ||
    entry.images.length + offset > perPage ||
    entry.images.filter((candidate) => candidate.id === imageId).length !== 1 ||
    sort === "random" ||
    sort === "random_-1"
  )
    return null;
  const start = Math.max(0, Math.min(index - 500, entry.images.length - 1000));
  const initialEntry: EntrySnapshot = readonlyCopy({
    ...entry,
    images: entry.images.slice(start, start + 1000),
    imageOffset: offset + start,
  });
  const image = initialEntry.images[index - start];
  if (!image) return null;
  let snapshot = Object.freeze({
    entry: initialEntry,
    image,
    position,
    totalCount: entry.totalCount,
  });
  return {
    getSnapshot: () => snapshot,
    dispose() {
      snapshot = Object.freeze({
        ...snapshot,
        entry: Object.freeze({ ...snapshot.entry, images: Object.freeze([]) }),
      });
    },
  };
}
