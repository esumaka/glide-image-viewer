import { browsingIdentity } from "../../viewer/entry";
import type { EntrySnapshot, ViewerImage } from "../../viewer/model";
import { maxSeedImages } from "./entry-coordinator";
import type { ImageListProps } from "./types";

type Variables = EntrySnapshot["variables"];

// A list extension can clone the host filter to point at the first loaded
// page. Compare the two raw filters before applying the entity constraints.
export function renderedQuery(
  descriptor: ImageListProps,
  rendered: ImageListProps,
  variables: Variables,
): Variables | null {
  if (
    descriptor.images !== rendered.images ||
    descriptor.totalCount !== rendered.totalCount
  )
    return null;
  if (descriptor.filter === rendered.filter) return variables;
  const { per_page: size, page } = variables.filter;
  if (rendered.images.length <= size) return null;
  try {
    const first = rendered.filter.currentPage;
    if (
      !Number.isSafeInteger(first) ||
      first < 1 ||
      first > page ||
      (page - first) * size >= rendered.images.length
    )
      return null;
    const key = (filter: ImageListProps["filter"]) =>
      JSON.stringify({
        ...filter.makeFindFilter(),
        page: first,
        criteria: filter.makeFilter(),
      });
    if (
      rendered.filter.itemsPerPage !== size ||
      rendered.filter.makeFindFilter().page !== first ||
      key(descriptor.filter) !== key(rendered.filter)
    )
      return null;
    return { ...variables, filter: { ...variables.filter, page: first } };
  } catch {
    return null;
  }
}

export function imageListSeed(
  entry: EntrySnapshot,
  imageId: string,
  index: number,
) {
  const { page, per_page: size } = entry.variables.filter;
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    !imageId ||
    index < 0 ||
    entry.images[index]?.id !== imageId ||
    entry.images.some((image, i) => i !== index && image.id === imageId)
  )
    return null;
  const merged = entry.images.length > size;
  if (!merged && entry.images.length <= maxSeedImages) return entry;
  const pageStart = Math.floor(index / size) * size;
  const start = Math.max(
    pageStart,
    Math.min(
      index - Math.floor(maxSeedImages / 2),
      pageStart + size - maxSeedImages,
    ),
  );
  return {
    ...entry,
    variables: {
      ...entry.variables,
      filter: { ...entry.variables.filter, page: page + pageStart / size },
    },
    images: entry.images.slice(
      start,
      Math.min(start + maxSeedImages, pageStart + size),
    ),
    imageOffset: start - pageStart,
    verifyPosition: merged,
  };
}

interface Fingerprint {
  firstId?: string;
  length: number;
  hash: number;
}

function fingerprint(
  images: readonly ViewerImage[],
  start = 0,
  length = images.length,
): Fingerprint {
  let hash = 2166136261;
  for (let index = start; index < start + length; index++) {
    for (const character of `${images[index]?.id}\0`)
      hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  }
  return { firstId: images[start]?.id, length, hash: hash >>> 0 };
}

// Match the previous run inside an expanded list, even after a prepend
// with de-duplication. Keep only bounded fingerprints, never the old arrays.
export function createListObserver() {
  const pages = new Map<string, Fingerprint>();
  let previous:
    | { query: string; count: number | null; page: string; items: Fingerprint }
    | undefined;
  let revision = 0;
  return (entry: EntrySnapshot) => {
    const query = browsingIdentity(entry);
    const { page, per_page: size } = entry.variables.filter;
    const key = `${page}/${size}`;
    const items = fingerprint(entry.images);
    const different =
      previous &&
      (previous.query !== query || previous.count !== entry.totalCount);
    if (different) pages.clear();
    const expanded =
      previous && items.length > size && items.length > previous.items.length;
    const old = expanded ? previous?.items : pages.get(key);
    let changed = !!different;
    if (old && !changed) {
      const start =
        expanded && previous?.page !== key
          ? entry.images.findIndex((image) => image.id === old.firstId)
          : 0;
      changed =
        start < 0 ||
        start + old.length > items.length ||
        (!expanded && items.length !== old.length) ||
        old.hash !==
          (old.length === items.length
            ? items
            : fingerprint(entry.images, start, old.length)
          ).hash;
    }
    pages.delete(key);
    pages.set(key, items);
    if (pages.size > 20) pages.delete(pages.keys().next().value ?? "");
    previous = { query, count: entry.totalCount, page: key, items };
    return changed ? `host:${++revision}` : null;
  };
}
