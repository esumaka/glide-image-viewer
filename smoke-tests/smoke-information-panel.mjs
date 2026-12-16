import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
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
let nextId = 0;
const pending = new Map();
const exceptions = [];
const metadataRequests = [];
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
      if (operation.operationName === "GlideViewerImage")
        metadataRequests.push(operation.variables);
    } catch {
      /* Ignore non-GraphQL request bodies. */
    }
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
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
async function waitFor(expression, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function graphql(query, variables = {}) {
  const result = await evaluate(
    `fetch('/graphql', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(${JSON.stringify({ query, variables })})}).then(response => response.json())`,
  );
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  return result.data;
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
async function key(key, code, windowsVirtualKeyCode) {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode,
  });
}
async function viewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 180));
}
async function geometry() {
  return evaluate(
    `(() => {const rect = selector => {const r=document.querySelector(selector).getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height};};const label=document.querySelector('.glide-title-label');return {viewport:{width:innerWidth,height:innerHeight},canvas:rect('.glide-main-canvas'),panel:rect('.glide-information-panel'),title:{...rect('.glide-title-label'),lineHeight:parseFloat(getComputedStyle(label).lineHeight),visible:label.firstElementChild.textContent,full:document.querySelector('.glide-information-title').title},scroll:rect('.glide-information-scroll')};})()`,
  );
}
async function openFixture() {
  await send("Page.navigate", {
    url: `${host}/images?q=GLIDE06&sortby=title&perPage=25`,
  });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "fixture list",
  );
  const before = await evaluate(
    `JSON.stringify(PluginApi.utils.StashService.getClient().cache.extract()['Image:${imageId}'])`,
  );
  await click(".image-card .preview-button button");
  await waitFor(
    "document.querySelector('.glide-information-title')?.title.startsWith('GLIDE06') && !document.querySelector('.glide-information-status')",
    "metadata panel",
  );
  const after = await evaluate(
    `JSON.stringify(PluginApi.utils.StashService.getClient().cache.extract()['Image:${imageId}'])`,
  );
  assert.equal(
    after,
    before,
    "Metadata reads must not alter the host image cache",
  );
}
async function nativeNewTab(selector, button = "left", modifiers = 2) {
  const before = await send("Target.getTargets");
  const point = await evaluate(
    `(() => {const node=document.querySelector(${JSON.stringify(selector)});node.scrollIntoView({block:'center'});const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    ...point,
    button,
    buttons: button === "middle" ? 4 : 1,
    modifiers,
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...point,
    button,
    buttons: 0,
    modifiers,
    clickCount: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const after = await send("Target.getTargets");
  const added = after.targetInfos.filter(
    (item) =>
      !before.targetInfos.some(
        (previous) => previous.targetId === item.targetId,
      ) && item.type === "page",
  );
  assert.equal(
    added.length,
    1,
    "The native anchor action should open one new tab",
  );
  assert.equal(
    await evaluate("Boolean(document.querySelector('.glide-image-viewer'))"),
    true,
  );
  for (const item of added)
    await send("Target.closeTarget", { targetId: item.targetId });
  await send("Target.activateTarget", { targetId: target.id });
  return added.map((item) => item.url);
}
const fields =
  "id title code date details photographer urls rating100 studio { id } performers { id } tags { id } galleries { id }";
const results = [];
let original;
let imageId;
let restoreInput;
let restoreVerified = false;
const update =
  "mutation Update($input: ImageUpdateInput!) { imageUpdate(input:$input) { id } }";
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await viewport(1440, 900);
  await send("Page.navigate", { url: `${host}/images` });
  await waitFor(
    "document.readyState === 'complete' && typeof PluginApi !== 'undefined' && document.querySelector('.image-card')",
    "host image list",
  );
  const fixture = await graphql(
    `query { findImages(filter:{per_page:1,sort:"id",direction:ASC}) { images { ${fields} } } findPerformers(filter:{per_page:2}){performers{id name}} findGalleries(filter:{per_page:2}){galleries{id title}} findStudios(filter:{per_page:1}){studios{id name}} findTags(filter:{per_page:2}){tags{id name}} version{version hash} }`,
  );
  original = fixture.findImages.images[0];
  imageId = original.id;
  restoreInput = {
    id: imageId,
    title: original.title,
    code: original.code,
    date: original.date,
    details: original.details,
    photographer: original.photographer,
    urls: original.urls,
    rating100: original.rating100,
    studio_id: original.studio?.id ?? null,
    performer_ids: original.performers.map((item) => item.id),
    tag_ids: original.tags.map((item) => item.id),
    gallery_ids: original.galleries.map((item) => item.id),
  };
  await writeFile(
    `${output}/fixture-before.json`,
    JSON.stringify({ original, restoreInput }, null, 2),
  );
  const prepared = {
    ...restoreInput,
    title: `GLIDE06 ${"沿海调查 Field notes with original metadata and a long unbroken filename  ".repeat(9)}TITLE-END`,
    code: "GLIDE06-CODE",
    date: "2026-11-30",
    photographer: "Original Photographer 原文摄影师",
    details: "GLIDE06 Original description 原文保留。\n".repeat(35),
    urls: [
      "https://example.org/glide06/first",
      "https://example.org/glide06/second",
    ],
    rating100: 85,
    studio_id: fixture.findStudios.studios[0]?.id ?? restoreInput.studio_id,
    performer_ids: fixture.findPerformers.performers.map((item) => item.id),
    tag_ids: fixture.findTags.tags.map((item) => item.id),
    gallery_ids: restoreInput.gallery_ids,
  };
  assert.ok(
    prepared.performer_ids.length >= 2 &&
      prepared.gallery_ids.length >= 1 &&
      prepared.tag_ids.length >= 2 &&
      prepared.studio_id,
  );
  await graphql(update, { input: prepared });
  await writeFile(
    `${output}/fixture-prepared.json`,
    JSON.stringify({ input: prepared, host: fixture.version }, null, 2),
  );
  await openFixture();
  const desktop = await geometry();
  assert.equal(desktop.panel.width, 330);
  assert.equal(desktop.canvas.x, 330);
  assert.equal(desktop.canvas.width, 1110);
  assert.ok(desktop.title.height <= desktop.title.lineHeight * 3 + 1);
  assert.ok(desktop.title.visible.endsWith("..."));
  assert.equal(desktop.title.full, prepared.title);
  const metadata = await evaluate(
    "({text:document.querySelector('.glide-information-panel').innerText, links:[...document.querySelectorAll('.glide-information-panel a')].map(a=>({href:a.getAttribute('href'),target:a.target,text:a.textContent}))})",
  );
  assert.ok(
    metadata.text.includes("GLIDE06-CODE") &&
      metadata.text.includes(prepared.photographer),
  );
  assert.ok(metadata.text.includes("4.25"));
  assert.equal(
    metadata.links.filter((item) => item.target === "_blank").length,
    2,
  );
  assert.equal(
    await evaluate(
      "Boolean(document.querySelector('.glide-expand-description'))",
    ),
    true,
  );
  await click(".glide-expand-description");
  assert.equal(
    await evaluate(
      "document.querySelector('.glide-expand-description').getAttribute('aria-expanded')",
    ),
    "true",
  );
  await click(".glide-expand-description");
  await screenshot("06-information-desktop");
  results.push({
    name: "desktop-real-metadata-and-cache",
    geometry: desktop,
    metadata,
  });
  await key("i", "KeyI", 73);
  assert.equal((await geometry()).canvas.width, 1440);
  await key("I", "KeyI", 73);
  assert.equal((await geometry()).canvas.width, 1110);
  await click(".glide-counter");
  await key("i", "KeyI", 73);
  assert.equal(
    await evaluate("document.querySelector('.glide-information-panel').hidden"),
    false,
  );
  await key("Escape", "Escape", 27);
  await click(".glide-information-title").catch(() => {});
  await waitFor(
    `location.pathname === '/images/${imageId}' && !document.querySelector('.glide-image-viewer')`,
    "title navigation after exit",
  );
  results.push({
    name: "information-keyboard-and-title-navigation",
    pathname: `/images/${imageId}`,
  });
  await openFixture();
  const modified = await nativeNewTab(".glide-entity-link");
  const middle = await nativeNewTab(".glide-entity-link", "middle", 0);
  results.push({ name: "native-modified-and-middle-links", modified, middle });
  for (const [width, height, expectedHeight] of [
    [1024, 900, 900],
    [1023, 1200, 480],
    [390, 844, 420],
    [390, 400, 400],
  ]) {
    await viewport(width, height);
    const layout = await geometry();
    assert.equal(layout.panel.height, expectedHeight);
    assert.equal(layout.canvas.width, width >= 1024 ? width - 330 : width);
    assert.equal(layout.canvas.x, width >= 1024 ? 330 : 0);
    if (width < 1024) {
      assert.ok(layout.title.visible.startsWith("GLIDE06"));
      assert.ok(layout.title.visible.endsWith("TITLE-END"));
      assert.ok(layout.title.visible.includes("..."));
      assert.ok(layout.title.height <= layout.title.lineHeight + 1);
    }
    results.push({ name: `layout-${width}-${height}`, geometry: layout });
    if (width === 390 && height === 844)
      await screenshot("06-information-narrow");
  }
  await viewport(1440, 900);
  for (const kind of ["performers", "galleries", "studios", "tags"]) {
    await openFixture();
    const selector = `.glide-information-panel a[href^='/${kind}/']`;
    const destination = await evaluate(
      `document.querySelector(${JSON.stringify(selector)}).getAttribute('href')`,
    );
    await click(selector);
    await waitFor(
      `location.pathname === ${JSON.stringify(destination)} && !document.querySelector('.glide-image-viewer')`,
      `${kind} navigation after exit`,
    );
    results.push({ name: `${kind}-detail-navigation`, pathname: destination });
  }
  await graphql(update, {
    input: {
      ...prepared,
      title: "",
      details: "GLIDE06 Short original description",
    },
  });
  await send("Page.navigate", {
    url: `${host}/images?q=GLIDE06&sortby=title&perPage=25`,
  });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "short-description list",
  );
  await click(".image-card .preview-button button");
  await waitFor(
    "document.querySelector('.glide-description')?.textContent === 'GLIDE06 Short original description'",
    "short description",
  );
  assert.equal(
    await evaluate("document.querySelector('.glide-expand-description')"),
    null,
  );
  const fallbackTitle = await evaluate(
    "document.querySelector('.glide-information-title').title",
  );
  assert.ok(fallbackTitle && !fallbackTitle.startsWith("GLIDE06"));
  results.push({
    name: "filename-fallback-and-actual-description-overflow",
    fallbackTitle,
  });
  const incompleteEntry = `(() => {
    const controller = PluginApi[Symbol.for('glide-image-viewer.installation')];
    const state = controller.getSession().getSnapshot();
    return controller.open({...state.entry,generation:state.entry.generation+1,images:[{id:state.image.id,paths:{thumbnail:state.image.paths.thumbnail}}]},state.image.id).status;
  })()`;
  const hostCacheBeforeSupplement = await evaluate(
    `JSON.stringify(PluginApi.utils.StashService.getClient().cache.extract()['Image:${imageId}'])`,
  );
  const metadataCount = metadataRequests.length;
  assert.equal(await evaluate(incompleteEntry), "accepted");
  await waitFor(
    "document.querySelector('.glide-description')?.textContent === 'GLIDE06 Short original description' && !document.querySelector('.glide-information-status')",
    "real metadata supplementation",
  );
  assert.ok(metadataRequests.length > metadataCount);
  assert.equal(
    await evaluate(
      `JSON.stringify(PluginApi.utils.StashService.getClient().cache.extract()['Image:${imageId}'])`,
    ),
    hostCacheBeforeSupplement,
  );
  results.push({
    name: "public-session-incomplete-entry-real-no-cache-query",
    newRequests: metadataRequests.length - metadataCount,
  });
  await send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  assert.equal(await evaluate(incompleteEntry), "accepted");
  await waitFor(
    "document.querySelector('.glide-information-retry')",
    "local information failure",
  );
  await screenshot("06-information-failure");
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await click(".glide-information-retry");
  await waitFor(
    "!document.querySelector('.glide-information-retry') && !document.querySelector('.glide-information-status') && document.querySelector('.glide-description')",
    "information retry recovery",
  );
  results.push({ name: "real-offline-information-retry", recovered: true });
  await viewport(390, 844);
  const scrollBefore = await evaluate(
    "({windowY:scrollY,position:document.querySelector('.glide-counter').textContent,canvas:document.querySelector('.glide-main-canvas').getBoundingClientRect().width})",
  );
  const scrollTop = await evaluate(
    "(() => { const node=document.querySelector('.glide-information-scroll');node.scrollTop=node.scrollHeight;return node.scrollTop;})()",
  );
  const scrollAfter = await evaluate(
    "({windowY:scrollY,position:document.querySelector('.glide-counter').textContent,canvas:document.querySelector('.glide-main-canvas').getBoundingClientRect().width})",
  );
  assert.ok(scrollTop > 0);
  assert.deepEqual(scrollAfter, scrollBefore);
  results.push({
    name: "independent-information-scroll",
    scrollTop,
    before: scrollBefore,
    after: scrollAfter,
  });
  assert.deepEqual(exceptions, []);
} catch (error) {
  await screenshot("06-failure").catch(() => {});
  await writeFile(
    `${output}/06-failure.json`,
    JSON.stringify({ error: String(error), results, exceptions }, null, 2),
  );
  throw error;
} finally {
  try {
    await send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    if (restoreInput) {
      await graphql(update, { input: restoreInput });
      const restored = (
        await graphql(`query($id:ID!){findImage(id:$id){${fields}}}`, {
          id: imageId,
        })
      ).findImage;
      const normalize = (image) => ({
        ...image,
        performers: [...image.performers].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
        tags: [...image.tags].sort((a, b) => a.id.localeCompare(b.id)),
        galleries: [...image.galleries].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
      });
      assert.deepEqual(normalize(restored), normalize(original));
      restoreVerified = true;
      await writeFile(
        `${output}/fixture-restored.json`,
        JSON.stringify({ restored, verified: true }, null, 2),
      );
    }
    await writeFile(
      `${output}/06-smoke-report.json`,
      JSON.stringify(
        {
          browser: browser.Browser,
          candidate: process.env.STASH_SMOKE_CANDIDATE,
          results,
          metadataRequests,
          exceptions,
          restoreVerified,
        },
        null,
        2,
      ),
    );
  } finally {
    socket.close();
  }
}
console.log(
  JSON.stringify({
    results: results.length,
    restoreVerified,
    exceptions: exceptions.length,
  }),
);
