import type { ViewerImage } from "./viewer-session";

export interface RatingFields {
  readonly id: string;
  readonly rating100: number | null;
}

export interface OCountFields {
  readonly id: string;
  readonly o_counter: number | null;
}

export type OCountOperation = "increment" | "decrement" | "reset";
export type MetadataField = "rating100" | "o_counter";
export type MetadataFields = { readonly id: string } & Partial<
  Pick<ViewerImage, MetadataField>
>;

export interface MetadataWriteBoundary {
  rate(
    id: string,
    rating100: number | null,
    signal: AbortSignal,
  ): Promise<RatingFields>;
  rating(id: string, signal: AbortSignal): Promise<RatingFields>;
  synchronize(fields: RatingFields, invalidate?: boolean): void;
  synchronizeMany?(fields: readonly MetadataFields[]): void;
  readonly oCount?: {
    write(
      id: string,
      operation: OCountOperation,
      signal: AbortSignal,
    ): Promise<OCountFields>;
    read(id: string, signal: AbortSignal): Promise<OCountFields>;
    synchronize(fields: OCountFields, invalidate?: boolean): void;
  };
  failure(
    image: { readonly id: string; readonly title?: string | null },
    recovered: boolean,
    field?: MetadataField,
  ): void;
}

export interface RatingWriteSnapshot {
  readonly status: "idle" | "saving" | "recovering" | "failed" | "blocked";
  readonly pending: number;
  readonly targetRating100?: number | null;
}

interface MetadataOperation {
  readonly image: { readonly id: string; readonly title?: string | null };
  readonly field: MetadataField;
  readonly execute: (signal: AbortSignal) => Promise<MetadataFields>;
  readonly recover: (signal: AbortSignal) => Promise<MetadataFields>;
  readonly targetRating100?: number | null;
}
interface ImageWrites {
  readonly queue: MetadataOperation[];
  status: RatingWriteSnapshot["status"];
  failedField?: MetadataField;
  blocked?: MetadataOperation;
  readonly versions: Record<MetadataField, number>;
  fields: MetadataFields;
}

export interface MetadataRead {
  readonly version: number;
  release(): void;
}

export function createMetadataWrites(boundary?: MetadataWriteBoundary) {
  type Listener = (
    id: string,
    fields?: MetadataFields,
    committedField?: MetadataField,
  ) => void;
  const listeners = new Set<Listener>();
  const images = new Map<string, ImageWrites>();
  let version = 0;
  const reads = new Set<MetadataRead>();
  const holders = new Set<{ ids: ReadonlySet<string> }>();
  function collect() {
    for (const [id, state] of images) {
      if (
        state.queue.length ||
        state.blocked ||
        [...holders].some((holder) => holder.ids.has(id)) ||
        [...reads].some(
          (read) => read.version < Math.max(...Object.values(state.versions)),
        )
      )
        continue;
      images.delete(id);
    }
  }
  const publish = (
    id: string,
    fields?: MetadataFields,
    committedField?: MetadataField,
  ) => {
    for (const listener of listeners) listener(id, fields, committedField);
  };
  async function request(
    operation: (signal: AbortSignal) => Promise<MetadataFields>,
  ): Promise<MetadataFields> {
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
  function accept(
    id: string,
    state: ImageWrites,
    operation: MetadataOperation,
    fields: MetadataFields,
    committedField?: MetadataField,
  ) {
    if (fields.id !== id)
      throw new Error("The metadata response has an unexpected image ID.");
    if (state.failedField === operation.field) state.failedField = undefined;
    state.versions[operation.field] = ++version;
    state.fields = { ...state.fields, ...fields };
    synchronize(fields, true);
    publish(id, fields, committedField);
  }
  function synchronize(fields: MetadataFields, invalidate = false) {
    if (fields.rating100 !== undefined)
      boundary?.synchronize(
        { id: fields.id, rating100: fields.rating100 },
        invalidate,
      );
    if (fields.o_counter !== undefined)
      boundary?.oCount?.synchronize(
        { id: fields.id, o_counter: fields.o_counter },
        invalidate,
      );
  }
  async function run(id: string, state: ImageWrites) {
    const operation = state.queue[0];
    if (!boundary || !operation) return;
    state.status = "saving";
    publish(id);
    try {
      const fields = await request(operation.execute);
      accept(id, state, operation, fields, operation.field);
    } catch {
      state.status = "recovering";
      publish(id);
      let recovered = false;
      try {
        const fields = await request(operation.recover);
        accept(id, state, operation, fields);
        recovered = true;
      } catch {
        // Failed O Count recovery pauses atomic operations until an explicit reread.
      }
      if (operation.field === "o_counter" && !recovered)
        state.blocked = operation;
      state.status = "failed";
      state.failedField = operation.field;
      try {
        boundary.failure(operation.image, recovered, operation.field);
      } catch {
        /* Host notifications must not block queued writes. */
      }
    } finally {
      state.queue.shift();
      if (
        state.queue.length &&
        (!state.blocked || state.queue[0]?.field === "rating100")
      ) {
        state.status = "saving";
        void run(id, state);
      } else if (state.status !== "failed") state.status = "idle";
      collect();
      publish(id);
    }
  }
  function enqueue(
    image: MetadataOperation["image"],
    field: MetadataField,
    execute: MetadataOperation["execute"],
    recover: MetadataOperation["recover"],
    targetRating100?: number | null,
  ) {
    let state = images.get(image.id);
    if (!state) {
      state = {
        queue: [],
        status: "idle",
        versions: { rating100: 0, o_counter: 0 },
        fields: { id: image.id },
      };
      images.set(image.id, state);
    }
    state.versions[field] = ++version;
    state.queue.push({
      image: { id: image.id, title: image.title },
      field,
      execute,
      recover,
      targetRating100,
    });
    if (!state.blocked && state.status !== "recovering")
      state.status = "saving";
    publish(image.id);
    if (
      state.queue.length === 1 &&
      state.status !== "recovering" &&
      (!state.blocked || field === "rating100")
    )
      void run(image.id, state);
  }
  return {
    enabled: !!boundary,
    oCountEnabled: !!boundary?.oCount,
    canSubmitOCount(id: string) {
      const state = images.get(id);
      return (
        !state?.blocked &&
        !(
          state?.status === "recovering" &&
          state.queue[0]?.field === "o_counter"
        )
      );
    },
    retryOCount(id: string) {
      const state = images.get(id);
      const operation = state?.blocked;
      if (
        !state ||
        !operation ||
        state.status === "recovering" ||
        (state.queue.length > 0 && state.status === "saving")
      )
        return false;
      state.status = "recovering";
      publish(id);
      void (async () => {
        try {
          const fields = await request(operation.recover);
          accept(id, state, operation, fields);
          state.blocked = undefined;
          state.status = "idle";
          if (state.queue.length) {
            state.status = "saving";
            void run(id, state);
          }
        } catch {
          state.status = "failed";
          try {
            boundary?.failure(operation.image, false, "o_counter");
          } catch {
            // Host notifications must not block recovery.
          }
        } finally {
          collect();
          publish(id);
        }
      })();
      return true;
    },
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
      if (!state) return image;
      const result = { ...image };
      for (const field of ["rating100", "o_counter"] as const) {
        if (
          state.versions[field] <= read.version &&
          !state.queue.some((operation) => operation.field === field)
        )
          continue;
        if (state.fields[field] !== undefined)
          result[field] = state.fields[field];
        else delete result[field];
      }
      return result;
    },
    synchronizeReads(images: readonly MetadataFields[]) {
      if (!images.length) return;
      if (boundary?.synchronizeMany) boundary.synchronizeMany(images);
      else for (const image of images) synchronize(image);
    },
    getSnapshot(
      id?: string,
      field: MetadataField = "rating100",
    ): RatingWriteSnapshot {
      const state = id ? images.get(id) : undefined;
      const operations = state?.queue.filter(
        (operation) => operation.field === field,
      );
      const pending = operations?.length ?? 0;
      let status: RatingWriteSnapshot["status"] = "idle";
      if (field === "o_counter" && state?.blocked)
        status = state.status === "recovering" ? "recovering" : "blocked";
      else if (pending) status = state?.status ?? "idle";
      else if (state?.failedField === field) status = "failed";
      return Object.freeze({
        status,
        pending,
        targetRating100: operations?.at(-1)?.targetRating100,
      });
    },
    subscribe(listener: Listener) {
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
      const id = image.id;
      enqueue(
        image,
        "rating100",
        (signal) => boundary.rate(id, rating100, signal),
        (signal) => boundary.rating(id, signal),
        rating100,
      );
    },
    submitOCount(
      image: MetadataOperation["image"],
      operation: OCountOperation,
    ) {
      const count = boundary?.oCount;
      if (!count) return;
      const id = image.id;
      enqueue(
        image,
        "o_counter",
        (signal) => count.write(id, operation, signal),
        (signal) => count.read(id, signal),
      );
    },
  };
}

export type MetadataWrites = ReturnType<typeof createMetadataWrites>;
