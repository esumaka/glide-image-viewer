import type { ViewerImage } from "./viewer-session";

export interface RatingFields {
  readonly id: string;
  readonly rating100: number | null;
}

export interface MetadataWriteBoundary {
  rate(
    id: string,
    rating100: number | null,
    signal: AbortSignal,
  ): Promise<RatingFields>;
  rating(id: string, signal: AbortSignal): Promise<RatingFields>;
  synchronize(fields: RatingFields, invalidate?: boolean): void;
  failure(
    image: { readonly id: string; readonly title?: string | null },
    recovered: boolean,
  ): void;
}

export interface RatingWriteSnapshot {
  readonly status: "idle" | "saving" | "recovering" | "failed";
  readonly pending: number;
}

interface RatingOperation {
  readonly image: { readonly id: string; readonly title?: string | null };
  readonly rating100: number | null;
}
interface ImageWrites {
  readonly queue: RatingOperation[];
  status: RatingWriteSnapshot["status"];
  version: number;
  fields?: RatingFields;
}

export interface MetadataRead {
  readonly version: number;
  release(): void;
}

export function createMetadataWrites(boundary?: MetadataWriteBoundary) {
  const listeners = new Set<(id: string, fields?: RatingFields) => void>();
  const images = new Map<string, ImageWrites>();
  let version = 0;
  const reads = new Set<MetadataRead>();
  const holders = new Set<{ ids: ReadonlySet<string> }>();
  function collect() {
    for (const [id, state] of images) {
      if (
        state.queue.length ||
        [...holders].some((holder) => holder.ids.has(id)) ||
        [...reads].some((read) => read.version < state.version)
      )
        continue;
      images.delete(id);
    }
  }
  const publish = (id: string, fields?: RatingFields) => {
    for (const listener of listeners) listener(id, fields);
  };
  async function request(
    operation: (signal: AbortSignal) => Promise<RatingFields>,
  ): Promise<RatingFields> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation(abort.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error("The metadata request timed out."));
          }, 30_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function run(id: string, state: ImageWrites) {
    const operation = state.queue[0];
    if (!boundary || !operation) return;
    try {
      const fields = await request((signal) =>
        boundary.rate(id, operation.rating100, signal),
      );
      if (fields.id !== id)
        throw new Error("The rating response has an unexpected image ID.");
      state.version = ++version;
      state.fields = fields;
      boundary.synchronize(fields, true);
      publish(id, fields);
    } catch {
      state.status = "recovering";
      publish(id);
      let recovered = false;
      try {
        const fields = await request((signal) => boundary.rating(id, signal));
        if (fields.id !== id)
          throw new Error(
            "The rating recovery returned an unexpected image ID.",
          );
        state.version = ++version;
        state.fields = fields;
        boundary.synchronize(fields, true);
        publish(id, fields);
        recovered = true;
      } catch {
        // Recovery is attempted once; a later explicit submission can try again.
      }
      state.status = "failed";
      try {
        boundary.failure(operation.image, recovered);
      } catch {
        /* Host notifications must not block queued writes. */
      }
    } finally {
      state.queue.shift();
      if (state.queue.length) {
        state.status = "saving";
        void run(id, state);
      } else if (state.status !== "failed") state.status = "idle";
      publish(id);
      collect();
    }
  }
  return {
    enabled: !!boundary,
    versionCount: () => images.size,
    retain() {
      const holder = { ids: new Set<string>() as ReadonlySet<string> };
      holders.add(holder);
      return {
        update(ids: readonly string[]) {
          holder.ids = new Set(ids);
          collect();
        },
        dispose() {
          holders.delete(holder);
          collect();
        },
      };
    },
    beginRead(): MetadataRead {
      const read = {
        version,
        release() {
          reads.delete(read);
          collect();
        },
      };
      reads.add(read);
      return read;
    },
    filterRead(image: ViewerImage, read: MetadataRead): ViewerImage {
      const state = images.get(image.id);
      if (!state || (state.version <= read.version && !state.queue.length))
        return image;
      const result = { ...image };
      if (state.fields) result.rating100 = state.fields.rating100;
      else delete result.rating100;
      return result;
    },
    synchronizeRead(image: ViewerImage) {
      if (image.rating100 !== undefined)
        boundary?.synchronize({ id: image.id, rating100: image.rating100 });
    },
    getSnapshot(id?: string): RatingWriteSnapshot {
      const state = id ? images.get(id) : undefined;
      return Object.freeze({
        status: state?.status ?? "idle",
        pending: state?.queue.length ?? 0,
      });
    },
    subscribe(listener: (id: string, fields?: RatingFields) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    submit(
      image: { readonly id: string; readonly title?: string | null },
      rating100: number | null,
    ) {
      if (!boundary) return;
      let state = images.get(image.id);
      if (!state) {
        state = { queue: [], status: "idle", version: 0 };
        images.set(image.id, state);
      }
      state.version = ++version;
      state.queue.push({
        image: { id: image.id, title: image.title },
        rating100,
      });
      state.status = "saving";
      publish(image.id);
      if (state.queue.length === 1) void run(image.id, state);
    },
  };
}

export type MetadataWrites = ReturnType<typeof createMetadataWrites>;
