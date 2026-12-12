import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";

assert.equal(typeof global.gc, "function", "Run Node with --expose-gc");
const sourceRoot = path.resolve(process.argv[2] ?? ".");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const source = path.join(sourceRoot, "src/viewer/browsing/set.ts");
const { createBrowsingSet } = await import(pathToFileURL(source).href);

function open() {
  const images = Array.from({ length: 1501 }, (_, index) => ({
    id: String(index),
    paths: { thumbnail: null },
  }));
  const entry = {
    listId: "gc-source",
    generation: 1,
    kind: "images",
    variables: {
      filter: { page: 1, per_page: 1501, sort: "path", direction: "ASC" },
      image_filter: {},
    },
    totalCount: 1501,
    images,
  };
  const collection = createBrowsingSet(entry, "750");
  assert.ok(collection);
  assert.equal(collection.getSnapshot().position, 751);
  assert.equal(collection.getSnapshot().image.id, "750");
  assert.equal(collection.getSnapshot().resources.cachedRecords, 1000);
  return {
    collection,
    references: {
      entry: new WeakRef(entry),
      initialArray: new WeakRef(images),
      trimmedFirst: new WeakRef(images[0]),
      trimmedLast: new WeakRef(images[1500]),
    },
  };
}

// Only the live public collection and weak references escape the caller.
const { collection, references } = open();
for (let attempt = 0; attempt < 12; attempt++) {
  await setImmediate();
  global.gc();
}
const alive = Object.fromEntries(
  Object.entries(references).map(([name, reference]) => [
    name,
    reference.deref() !== undefined,
  ]),
);
const result = {
  recordedAt: new Date().toISOString(),
  node: process.version,
  sourceRoot,
  sourceSha256: createHash("sha256")
    .update(await readFile(source))
    .digest("hex"),
  initialRecords: 1501,
  cachedRecords: collection.getSnapshot().resources.cachedRecords,
  position: collection.getSnapshot().position,
  alive,
};
console.log(JSON.stringify(result, null, 2));
collection.dispose();
assert.deepEqual(alive, {
  entry: false,
  initialArray: false,
  trimmedFirst: false,
  trimmedLast: false,
});
