import type { EntrySnapshot } from "../model";
import type { ImageDataBoundary } from "./boundary";

// The selected image can change during a read. Search all pages already
// received for the current ID, without restarting the request budget.
export async function locateImage(
  boundary: ImageDataBoundary,
  variables: EntrySnapshot["variables"],
  estimate: number,
  currentId: () => string | undefined,
  signal: AbortSignal,
) {
  const size = Math.min(variables.filter.per_page, 1000);
  const expected = Math.floor((estimate - 1) / size) + 1;
  const positions = new Map<string, number>();
  let total = Infinity;
  for (const page of [expected, expected - 1, expected + 1]) {
    const start = (page - 1) * size;
    if (page < 1 || start >= total) continue;
    const result = await boundary.page(
      {
        ...variables,
        filter: { ...variables.filter, page, per_page: size },
      },
      signal,
    );
    if (signal.aborted) return null;
    total = result.totalCount;
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      result.images.length > size
    )
      return null;
    for (const [i, image] of result.images.entries()) {
      if (positions.has(image.id)) return null;
      positions.set(image.id, start + i + 1);
    }
    const id = currentId();
    const position = id && positions.get(id);
    if (position && position <= total) return { position, total, id };
  }
  return null;
}
