import type { EntrySnapshot } from "./viewer-session";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

/** Pagination and display mode do not change the browsing set. */
export function browsingIdentity(entry: EntrySnapshot): string {
  const { page: _page, per_page: _perPage, ...filter } = entry.variables.filter;
  return JSON.stringify(
    canonical({
      kind: entry.kind,
      source: entry.source,
      filter,
      image_filter: entry.variables.image_filter,
    }),
  );
}

export function writeChangesBrowsingSet(
  entry: EntrySnapshot,
  field: "rating100" | "o_counter",
): boolean {
  const sort = entry.variables.filter.sort;
  const sorts =
    field === "rating100" ? ["rating", "rating100"] : ["o_counter", "o_count"];
  const containsField = (value: unknown): boolean =>
    !!value &&
    typeof value === "object" &&
    Object.entries(value).some(
      ([key, child]) => key === field || containsField(child),
    );
  return (
    sorts.includes(sort ?? "") || containsField(entry.variables.image_filter)
  );
}
