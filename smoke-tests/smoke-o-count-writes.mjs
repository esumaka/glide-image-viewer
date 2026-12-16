import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
let imageId = process.env.STASH_O_COUNT_FIXTURE_ID;
await mkdir(output, { recursive: true });
const browser = await (await fetch(`${cdp}/json/version`)).json();
const target = await (
  await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })
).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
const pending = new Map();
const exceptions = [];
const protocolErrors = [];
const canceledRequests = new Set();
const cacheSamples = [];
const requests = [];
const held = [];
let nextId = 0;
let holdNextOperation;
let failNextCount = false;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    if (message.error)
      callbacks.reject(new Error(JSON.stringify(message.error)));
    else callbacks.resolve(message.result);
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(
      message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text,
    );
  } else if (
    message.method === "Network.requestWillBeSent" &&
    message.params.request.postData
  ) {
    try {
      const operation = JSON.parse(message.params.request.postData);
      if (operation.operationName)
        requests.push({
          operation: operation.operationName,
          variables: operation.variables,
          at: Date.now(),
        });
    } catch {
      /* Non-GraphQL requests are outside this test. */
    }
  } else if (
    message.method === "Network.loadingFailed" &&
    message.params.canceled
  ) {
    canceledRequests.add(message.params.requestId);
  } else if (message.method === "Fetch.requestPaused") {
    void intercept(message.params).catch((error) =>
      protocolErrors.push({
        error: String(error),
        requestId: message.params.requestId,
        networkId: message.params.networkId,
        at: Date.now(),
      }),
    );
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function intercept(event) {
  let operation;
  try {
    operation = JSON.parse(event.request.postData ?? "{}").operationName;
  } catch {
    /* Continue non-GraphQL traffic. */
  }
  if (
    !event.responseStatusCode &&
    failNextCount &&
    operation === "GlideViewerResetO"
  ) {
    failNextCount = false;
    await send("Fetch.failRequest", {
      requestId: event.requestId,
      errorReason: "Failed",
    });
  } else if (
    holdNextOperation &&
    event.responseStatusCode &&
    holdNextOperation === operation
  ) {
    holdNextOperation = undefined;
    const response = await send("Fetch.getResponseBody", {
      requestId: event.requestId,
    });
    held.push({
      requestId: event.requestId,
      operation,
      body: response.base64Encoded
        ? Buffer.from(response.body, "base64").toString("utf8")
        : response.body,
    });
  } else await send("Fetch.continueRequest", { requestId: event.requestId });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails)
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text,
    );
  return result.result.value;
}
async function until(predicate, label) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const waitFor = (expression, label) =>
  until(() => evaluate(`Boolean(${expression})`), label);
async function graphql(query, variables = {}) {
  const response = await evaluate(
    `fetch('/graphql', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({ query, variables })})}).then(response=>response.json())`,
  );
  assert.equal(response.errors, undefined, JSON.stringify(response.errors));
  return response.data;
}
const controller = "PluginApi[Symbol.for('glide-image-viewer.installation')]";
const snapshot = `${controller}.getSession()?.getSnapshot()`;
async function sampleCache(label) {
  const state = await evaluate(
    `(() => {const image=PluginApi.utils.StashService.getClient().cache.extract()['Image:'+${JSON.stringify(imageId)}];return {exists:!!image,hasRating:!!image&&Object.hasOwn(image,'rating100'),rating100:image?.rating100,o_counter:image?.o_counter};})()`,
  );
  cacheSamples.push({ label, at: Date.now(), ...state });
}
const rateRequests = () =>
  requests.filter((request) => request.operation === "GlideViewerRateImage");
const click = (selector) =>
  evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function key(key, code, windowsVirtualKeyCode) {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode,
    ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}),
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode,
  });
}
async function edit(value) {
  if (
    !(await evaluate("Boolean(document.querySelector('.glide-rating-input'))"))
  )
    await click("button.glide-rating-number");
  await waitFor(
    "document.activeElement?.classList.contains('glide-rating-input')",
    "rating editor focus",
  );
  await evaluate("document.querySelector('.glide-rating-input').select()");
  await key("Backspace", "Backspace", 8);
  if (value) await send("Input.insertText", { text: value });
  await key("Enter", "Enter", 13);
}
async function waitSaved(rating100) {
  await waitFor(
    `${snapshot}?.image?.id === ${JSON.stringify(imageId)} && ${snapshot}?.image?.rating100 === ${JSON.stringify(rating100)} && ${snapshot}?.ratingWrite.pending === 0`,
    `saved rating ${rating100}`,
  );
}
async function close() {
  await evaluate(`${controller}.getSession()?.close('button')`);
  await waitFor(`!${controller}.getSession()`, "viewer close");
}
async function openFixture() {
  await send("Page.navigate", {
    url: `${host}/images?sortby=id&sortdir=asc&perPage=25&p=${Math.ceil(fixturePositions.get(imageId) / 25)}`,
  });
  const selector = `.image-card:has(a[href='/images/${imageId}']) .preview-button button`;
  await waitFor(
    `document.readyState === 'complete' && document.querySelector(${JSON.stringify(selector)})`,
    "designated image card",
  );
  await click(selector);
  await waitFor(
    `${snapshot}?.image?.id === ${JSON.stringify(imageId)} && document.querySelector('button.glide-rating-number')`,
    "editable fixture information",
  );
}
async function releaseHeld() {
  const item = held.shift();
  assert.ok(item, "A real response must be held before releasing it");
  await send("Fetch.continueRequest", { requestId: item.requestId });
  return item;
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}

let secondId = process.env.STASH_O_COUNT_SECOND_ID;
const fields =
  "id title code date details photographer urls rating100 o_counter updated_at studio{id} performers{id} tags{id} galleries{id} visual_files{... on ImageFile{id path basename} ... on VideoFile{id path basename}}";
const read = `query CountFixture($id:ID!){findImage(id:$id){${fields}}}`;
const update =
  "mutation UpdateCountFixture($input:ImageUpdateInput!){imageUpdate(input:$input){id rating100}}";
const countOperations = [
  "GlideViewerIncrementO",
  "GlideViewerDecrementO",
  "GlideViewerResetO",
];
const countRequests = () =>
  requests.filter((request) => countOperations.includes(request.operation));
const dispatch = (command) =>
  evaluate(`${controller}.getSession().dispatch(${JSON.stringify(command)})`);
const savedCount = (value) =>
  waitFor(
    `${snapshot}?.image?.o_counter === ${value} && ${snapshot}?.oCountWrite.pending === 0`,
    `server count ${value}`,
  );
const results = [];
const created = { performers: [], studios: [] };
const originals = [];
let originalConfiguration;
let originalStatistics;
let associationsBefore;
let touched = false;
let actor;
let parent;
let studio;
let aggregateDocument;
const fixturePositions = new Map();
async function atomic(name, id) {
  return graphql(`mutation FixtureAtomic($id:ID!){${name}(id:$id)}`, { id });
}
async function setCount(id, value) {
  assert.ok(
    Number.isInteger(value) && value >= 0,
    "A stored count is required for exact fixture restoration",
  );
  await atomic("imageResetO", id);
  for (let index = 0; index < value; index++)
    await atomic("imageIncrementO", id);
}
async function aggregates() {
  return graphql(
    `query FixtureAggregates { findPerformer(id:"${actor}"){id o_counter} child:findStudio(id:"${studio}"){id o_counter all:o_counter(depth:-1)} parent:findStudio(id:"${parent}"){id o_counter all:o_counter(depth:-1)} stats{total_o_count} }`,
  );
}
async function assertAggregates(count, label) {
  const value = await aggregates();
  assert.equal(value.findPerformer.o_counter, count);
  assert.equal(value.child.o_counter, count);
  assert.equal(value.child.all, count);
  assert.equal(value.parent.o_counter, 0);
  assert.equal(value.parent.all, count);
  results.push({ name: label, server: value });
  return value;
}
async function readAssociations(images) {
  const performerIds = [
    ...new Set(
      images.flatMap((image) => image.performers.map((entity) => entity.id)),
    ),
  ];
  const studioIds = new Set(
    images.flatMap((image) => (image.studio ? [image.studio.id] : [])),
  );
  const performers = [];
  const studios = [];
  for (const id of performerIds)
    performers.push(
      (
        await graphql(
          "query OriginalPerformer($id:ID!){findPerformer(id:$id){id o_counter}}",
          { id },
        )
      ).findPerformer,
    );
  for (const id of studioIds) {
    const value = (
      await graphql(
        "query OriginalStudio($id:ID!){findStudio(id:$id){id o_counter all:o_counter(depth:-1) parent_studio{id}}}",
        { id },
      )
    ).findStudio;
    studios.push(value);
    if (value.parent_studio) studioIds.add(value.parent_studio.id);
  }
  return { performers, studios };
}
async function watchAggregates() {
  aggregateDocument = `query GlideSmokeOAggregates { findPerformer(id:"${actor}"){id name o_counter} child:findStudio(id:"${studio}"){id name o_counter all:o_counter(depth:-1)} parent:findStudio(id:"${parent}"){id name o_counter all:o_counter(depth:-1)} stats{total_o_count} }`;
  await evaluate(
    `(() => {const client=PluginApi.utils.StashService.getClient();window.glideCountWatch=client.watchQuery({query:PluginApi.libraries.Apollo.gql(${JSON.stringify(aggregateDocument)}),fetchPolicy:'network-only'}).subscribe({next:value=>{window.glideCountAggregates=value.data},error:error=>{window.glideCountAggregateError=String(error)}});})()`,
  );
  await waitFor("window.glideCountAggregates?.stats", "active aggregate query");
}
async function activeAggregates(count) {
  await waitFor(
    `window.glideCountAggregates?.findPerformer?.o_counter === ${count} && window.glideCountAggregates?.child?.o_counter === ${count} && window.glideCountAggregates?.parent?.all === ${count}`,
    "active aggregate synchronization",
  );
}
async function stopWatch() {
  await evaluate(
    "window.glideCountWatch?.unsubscribe(); delete window.glideCountWatch;",
  ).catch(() => {});
}
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.navigate", { url: `${host}/images` });
  await waitFor(
    "document.readyState === 'complete' && typeof PluginApi !== 'undefined' && document.querySelector('.image-card')",
    "host image list",
  );
  originalConfiguration = await graphql(
    "query CountConfiguration {configuration{interface{language}} version{version hash} stats{total_o_count}}",
  );
  originalStatistics = originalConfiguration.stats;
  const inventory = await graphql(
    "query CountFixtureInventory {findImages(filter:{per_page:-1}){images{id visual_files{... on ImageFile{basename} ... on VideoFile{basename}}}}}",
  );
  imageId ??= inventory.findImages.images.find(
    (image) => image.visual_files[0]?.basename === "Architecture-001.jpg",
  )?.id;
  secondId ??= inventory.findImages.images.find(
    (image) => image.visual_files[0]?.basename === "Architecture-002.jpg",
  )?.id;
  assert.ok(
    imageId && secondId,
    "Both designated Architecture images must exist",
  );
  for (const [id, basename] of [
    [imageId, "Architecture-001.jpg"],
    [secondId, "Architecture-002.jpg"],
  ]) {
    const image = (await graphql(read, { id })).findImage;
    assert.equal(
      image?.visual_files?.[0]?.basename,
      basename,
      "Only the designated Architecture fixture may be changed",
    );
    assert.ok(
      image.visual_files[0].path
        .replaceAll("\\", "/")
        .endsWith(`/Architecture/${basename}`),
      "The designated Architecture media path must match its basename",
    );
    assert.ok(Number.isInteger(image.o_counter) && image.o_counter >= 0);
    originals.push(image);
  }
  const ordered = await graphql(
    'query CountFixturePositions {findImages(filter:{per_page:-1,sort:"id",direction:ASC}){images{id}}}',
  );
  for (const id of [imageId, secondId]) {
    const position =
      ordered.findImages.images.findIndex((image) => image.id === id) + 1;
    assert.ok(
      position > 0,
      "The designated fixture must belong to the current browsing set",
    );
    fixturePositions.set(id, position);
  }
  associationsBefore = await readAssociations(originals);
  await writeFile(
    `${output}/fixture-before.json`,
    JSON.stringify(
      { originals, configuration: originalConfiguration, associationsBefore },
      null,
      2,
    ),
  );
  actor = (
    await graphql(
      "mutation CreateCountPerformer($input:PerformerCreateInput!){performerCreate(input:$input){id}}",
      { input: { name: "Glide 08 synthetic count performer" } },
    )
  ).performerCreate.id;
  created.performers.push(actor);
  parent = (
    await graphql(
      "mutation CreateCountStudio($input:StudioCreateInput!){studioCreate(input:$input){id}}",
      { input: { name: "Glide 08 synthetic parent studio" } },
    )
  ).studioCreate.id;
  created.studios.push(parent);
  studio = (
    await graphql(
      "mutation CreateCountStudio($input:StudioCreateInput!){studioCreate(input:$input){id}}",
      { input: { name: "Glide 08 synthetic child studio", parent_id: parent } },
    )
  ).studioCreate.id;
  created.studios.push(studio);
  await writeFile(
    `${output}/created-entities.json`,
    JSON.stringify(created, null, 2),
  );
  touched = true;
  for (const original of originals) {
    await graphql(update, {
      input: {
        id: original.id,
        rating100: 85,
        performer_ids: [actor],
        studio_id: studio,
      },
    });
    await setCount(original.id, 0);
  }
  const base = await assertAggregates(0, "prepared-zero-aggregates");
  await openFixture();
  assert.equal(
    await evaluate(
      "document.querySelector('.glide-o-count-value').textContent",
    ),
    "0",
  );
  assert.equal(
    await evaluate("document.querySelector('.glide-o-count-action').disabled"),
    true,
  );
  const beforeExpand = await evaluate(
    "document.querySelector('.glide-o-count-drawer').getBoundingClientRect().width",
  );
  await click(".glide-o-count-more");
  await waitFor(
    "document.querySelector('.glide-o-count-drawer').getBoundingClientRect().width >= 47",
    "expanded auxiliary actions",
  );
  const transition = await evaluate(
    "(() => {const node=document.querySelector('.glide-o-count-drawer');return {width:node.getBoundingClientRect().width,transition:getComputedStyle(node).transitionDuration}})()",
  );
  assert.equal(beforeExpand, 0);
  assert.match(transition.transition, /0.26s/);
  await screenshot("08-desktop-zero-expanded");
  results.push({ name: "zero-disabled-and-real-expansion", transition });
  await watchAggregates();
  const initialRequests = countRequests().length;
  await evaluate(
    "for(let index=0;index<3;index++) document.querySelector('.glide-o-count-trigger').click()",
  );
  await savedCount(3);
  await sampleCache("three-atomic-clicks");
  assert.equal(cacheSamples.at(-1).o_counter, 3);
  assert.equal(cacheSamples.at(-1).rating100, 85);
  const hostCardCount = `.image-card:has(a[href='/images/${imageId}']) [data-action='o-counter'] .count-value`;
  await waitFor(
    `document.querySelector(${JSON.stringify(hostCardCount)})?.textContent === '3'`,
    "native host card O Count",
  );
  results.push({ name: "native-host-card-count", imageId, count: 3 });
  await activeAggregates(3);
  assert.equal(countRequests().length - initialRequests, 3);
  const three = await assertAggregates(
    3,
    "three-atomic-clicks-and-active-aggregates",
  );
  assert.equal(three.stats.total_o_count - base.stats.total_o_count, 3);
  await click(".glide-o-count-action");
  await savedCount(2);
  await activeAggregates(2);
  await atomic("imageResetO", imageId);
  await click(".glide-o-count-action");
  await savedCount(0);
  await activeAggregates(0);
  await assertAggregates(0, "external-zero-not-fixed-minus-one");
  await click(".glide-o-count-trigger");
  await savedCount(1);
  await click(".glide-o-count-action:last-child");
  await savedCount(0);
  await activeAggregates(0);
  results.push({ name: "real-reset-and-zero-boundary" });
  await send("Fetch.enable", {
    patterns: [
      { urlPattern: "*/graphql", requestStage: "Request" },
      { urlPattern: "*/graphql", requestStage: "Response" },
    ],
  });
  holdNextOperation = "GlideViewerIncrementO";
  const beforeUnknown = countRequests().length;
  await click(".glide-o-count-trigger");
  await until(() => held.length === 1, "real committed count response held");
  assert.equal((await graphql(read, { id: imageId })).findImage.o_counter, 1);
  await waitFor(
    `${snapshot}?.oCountWrite.pending === 0 && ${snapshot}?.image?.o_counter === 1`,
    "unknown result recovery without resend",
  );
  assert.equal(countRequests().length - beforeUnknown, 1);
  await send("Fetch.continueRequest", {
    requestId: held.shift().requestId,
  }).catch(() => {});
  await activeAggregates(1);
  results.push({
    name: "timeout-after-real-server-commit-recovers-without-retry",
  });
  holdNextOperation = "GlideViewerIncrementO";
  await click(".glide-o-count-trigger");
  await until(() => held.length === 1, "queued atomic response");
  await edit("4.8");
  await dispatch({ type: "decrement-o-count", source: "o-count" });
  await dispatch({ type: "reset-o-count", source: "o-count" });
  await dispatch({
    type: "jump",
    position: fixturePositions.get(secondId),
    source: "position",
  });
  await waitFor(
    `${snapshot}?.image?.id === ${JSON.stringify(secondId)}`,
    "second designated image",
  );
  await click(".glide-o-count-trigger");
  await savedCount(1);
  await close();
  await releaseHeld();
  await until(async () => {
    const value = (await graphql(read, { id: imageId })).findImage;
    return value.rating100 === 96 && value.o_counter === 0;
  }, "closed original-image queue");
  await assertAggregates(1, "interleaved-rating-count-other-image-and-close");
  await openFixture();
  await savedCount(0);
  await waitSaved(96);
  await sampleCache("interleaved-fields-after-close");
  assert.equal(cacheSamples.at(-1).o_counter, 0);
  assert.equal(cacheSamples.at(-1).rating100, 96);
  assert.equal(rateRequests().length, 1);
  assert.equal(await evaluate(`${snapshot}.image.rating100`), 96);
  await click(".glide-o-count-trigger");
  await savedCount(1);
  await click(".glide-o-count-more");
  failNextCount = true;
  await click(".glide-o-count-action:last-child");
  await close();
  await waitFor(
    `Array.from(document.querySelectorAll('.toast')).some(node=>node.textContent.includes('O Count') && node.textContent.includes(${JSON.stringify(`(#${imageId})`)}))`,
    "original-image count failure toast after closing",
  );
  assert.equal((await graphql(read, { id: imageId })).findImage.o_counter, 1);
  results.push({
    name: "closed-failure-restores-count-and-names-original-image",
  });
  await stopWatch();
  await send("Fetch.disable");
  await openFixture();
  await watchAggregates();
  await stopWatch();
  await click(".glide-o-count-trigger");
  await savedCount(2);
  const inactive = await evaluate(
    `(() => {const cache=PluginApi.utils.StashService.getClient().cache.extract();return {entities:["Performer:${actor}","Studio:${studio}","Studio:${parent}"].map(id=>({id,fields:Object.keys(cache[id]??{}).filter(key=>key.startsWith('o_counter'))})),statsMissing:!Object.hasOwn(cache.ROOT_QUERY??{},'stats')};})()`,
  );
  assert.equal(inactive.statsMissing, true);
  assert.ok(inactive.entities.every((entity) => entity.fields.length === 0));
  const reread = await evaluate(
    `PluginApi.utils.StashService.getClient().query({query:PluginApi.libraries.Apollo.gql(${JSON.stringify(aggregateDocument)}),fetchPolicy:'cache-first'}).then(result=>result.data)`,
  );
  assert.equal(reread.findPerformer.o_counter, 3);
  assert.equal(reread.parent.all, 3);
  results.push({
    name: "inactive-aggregates-invalidated-and-reread",
    inactive,
    reread,
  });
  await close();
  for (const [locale, label] of [
    ["zh-CN", "展开辅助操作"],
    ["zh-TW", "展開輔助操作"],
    ["fr-FR", "More actions"],
  ]) {
    await graphql(
      "mutation CountLocale($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
      { input: { language: locale } },
    );
    await openFixture();
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-o-count-more').getAttribute('aria-label')",
      ),
      label,
    );
    await click(".glide-o-count-more");
    await waitFor(
      "document.querySelector('.glide-o-count-drawer').getBoundingClientRect().width >= 47",
      "localized expanded actions",
    );
    await screenshot(`08-${locale}-expanded`);
    results.push({ name: "host-locale-controls", locale });
    await close();
  }
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await openFixture();
  if (
    await evaluate("document.querySelector('.glide-information-panel').hidden")
  )
    await click(".glide-information-toggle");
  await click(".glide-o-count-more");
  await waitFor(
    "document.querySelector('.glide-o-count-drawer').getBoundingClientRect().width >= 47",
    "narrow expanded actions",
  );
  const geometry = await evaluate(
    "(() => {const count=document.querySelector('.glide-o-count').getBoundingClientRect(),panel=document.querySelector('.glide-information-panel').getBoundingClientRect();return {count:{x:count.x,width:count.width,right:count.right},panel:{x:panel.x,width:panel.width}}})()",
  );
  assert.ok(geometry.count.x >= 0 && geometry.count.right <= 390);
  await screenshot("08-narrow-expanded");
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  assert.equal(
    await evaluate(
      "getComputedStyle(document.querySelector('.glide-o-count-drawer')).transitionDuration",
    ),
    "0s",
  );
  results.push({ name: "reduced-motion-removes-accordion-transition" });
  await close();
  results.push({ name: "narrow-real-controls", geometry });
  assert.deepEqual(exceptions, []);
  const canceledInterceptions = protocolErrors.filter(
    (error) =>
      error.error.includes("Invalid InterceptionId") &&
      canceledRequests.has(error.networkId),
  );
  const unexplainedProtocolErrors = protocolErrors.filter(
    (error) => !canceledInterceptions.includes(error),
  );
  assert.deepEqual(unexplainedProtocolErrors, []);
  await writeFile(
    `${output}/08-smoke-report.json`,
    JSON.stringify(
      {
        browser: browser.Browser,
        results,
        exceptions,
        protocolErrors: unexplainedProtocolErrors,
        canceledInterceptions,
        canceledRequests: [...canceledRequests],
        cacheSamples,
        requests,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      passed: true,
      tests: results.length,
      exceptions: exceptions.length,
      output,
    }),
  );
} catch (error) {
  await writeFile(
    `${output}/08-failure.json`,
    JSON.stringify(
      {
        error: String(error),
        stack: error.stack,
        results,
        requests,
        exceptions,
        protocolErrors,
        created,
      },
      null,
      2,
    ),
  );
  await screenshot("08-failure").catch(() => {});
  throw error;
} finally {
  let restored = false;
  try {
    await send("Fetch.disable").catch(() => {});
    for (const item of held)
      await send("Fetch.continueRequest", { requestId: item.requestId }).catch(
        () => {},
      );
    await stopWatch();
    await evaluate(`${controller}.getSession()?.close('unmount')`).catch(
      () => {},
    );
    if (touched) {
      for (const original of originals) {
        await evaluate(
          `${controller}.open({listId:'count-cleanup',generation:1,kind:'images',variables:{filter:{page:1,per_page:1},image_filter:{}},totalCount:1,images:[{id:${JSON.stringify(original.id)},paths:{thumbnail:null,image:null},visual_files:[],rating100:null,o_counter:0}]},${JSON.stringify(original.id)})`,
        );
        await waitFor(
          `${snapshot}?.ratingWrite.pending === 0 && ${snapshot}?.oCountWrite.pending === 0`,
          "submitted metadata queue cleanup",
        );
        await evaluate(`${controller}.getSession()?.close('unmount')`);
        await graphql(update, {
          input: {
            id: original.id,
            rating100: original.rating100,
            performer_ids: original.performers.map((entity) => entity.id),
            studio_id: original.studio?.id ?? null,
          },
        });
        await setCount(original.id, original.o_counter);
      }
    }
    for (const id of [...created.studios].reverse())
      await graphql(
        "mutation DestroyCountStudio($input:StudioDestroyInput!){studioDestroy(input:$input)}",
        { input: { id } },
      );
    for (const id of created.performers)
      await graphql(
        "mutation DestroyCountPerformer($input:PerformerDestroyInput!){performerDestroy(input:$input)}",
        { input: { id } },
      );
    const destroyedEntities = [];
    for (const id of created.studios) {
      const value = await graphql(
        "query VerifyDestroyedStudio($id:ID!){findStudio(id:$id){id}}",
        { id },
      );
      assert.equal(value.findStudio, null);
      destroyedEntities.push({ type: "Studio", id, absent: true });
    }
    for (const id of created.performers) {
      const value = await graphql(
        "query VerifyDestroyedPerformer($id:ID!){findPerformer(id:$id){id}}",
        { id },
      );
      assert.equal(value.findPerformer, null);
      destroyedEntities.push({ type: "Performer", id, absent: true });
    }
    if (originalConfiguration)
      await graphql(
        "mutation RestoreCountLocale($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
        { input: originalConfiguration.configuration.interface },
      );
    const final = [];
    const comparisons = [];
    for (const original of originals) {
      const value = (await graphql(read, { id: original.id })).findImage;
      final.push(value);
      comparisons.push({
        id: original.id,
        fields: Object.fromEntries(
          Object.keys(original)
            .filter((field) => field !== "updated_at")
            .map((field) => [
              field,
              JSON.stringify(original[field]) === JSON.stringify(value[field]),
            ]),
        ),
      });
    }
    const associationFinal = await readAssociations(originals);
    const statisticsFinal = await graphql(
      "query RestoredCountStats {stats{total_o_count} configuration{interface{language}}}",
    );
    restored =
      comparisons.every((comparison) =>
        Object.values(comparison.fields).every(Boolean),
      ) &&
      JSON.stringify(associationFinal) === JSON.stringify(associationsBefore) &&
      statisticsFinal.stats.total_o_count ===
        originalStatistics.total_o_count &&
      statisticsFinal.configuration.interface.language ===
        originalConfiguration.configuration.interface.language;
    await writeFile(
      `${output}/fixture-restored.json`,
      JSON.stringify(
        {
          verified: restored,
          comparisons,
          final,
          associationFinal,
          statisticsFinal,
          destroyedEntities,
          updatedAtRestored: false,
        },
        null,
        2,
      ),
    );
    assert.equal(
      restored,
      true,
      "Every original fixture field, association aggregate, locale and total must be restored",
    );
  } catch (error) {
    await writeFile(
      `${output}/cleanup-error.json`,
      JSON.stringify({ error: String(error), stack: error.stack }, null, 2),
    );
    console.error("O Count fixture cleanup failed.", error);
    process.exitCode = 1;
  } finally {
    await send("Target.closeTarget", { targetId: target.id }).catch(() => {});
    socket.close();
    console.log(
      JSON.stringify({ fixtureRestored: restored, fixtureTouched: touched }),
    );
  }
}
