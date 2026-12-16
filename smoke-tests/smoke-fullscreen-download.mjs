import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
await mkdir(output, { recursive: true });
const browser = await (await fetch(`${cdp}/json/version`)).json();
let target = await (
  await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })
).json();
let socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let nextId = 0;
const pending = new Map();
const exceptions = [];
const contexts = new Map();
let contextId;
const mutations = [];
const onPageMessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    if (message.error)
      callbacks.reject(new Error(JSON.stringify(message.error)));
    else callbacks.resolve(message.result);
  } else if (message.method === "Runtime.executionContextCreated") {
    const context = message.params.context;
    if (context.auxData?.isDefault)
      contexts.set(context.auxData.frameId, context.id);
  } else if (message.method === "Runtime.executionContextDestroyed") {
    for (const [frame, id] of contexts)
      if (id === message.params.executionContextId) contexts.delete(frame);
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
      if (/^\s*mutation\b/.test(operation.query ?? ""))
        mutations.push(operation.operationName ?? operation.query);
    } catch {
      /* Ignore non-GraphQL request bodies. */
    }
  }
};
socket.onmessage = onPageMessage;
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
    contextId,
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
async function click(selector, index = 0) {
  await evaluate(
    `(() => {const node=document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if(!node || node.disabled) throw new Error('Control is unavailable: '+${JSON.stringify(selector)}); node.focus();node.click();})()`,
  );
}
async function pointer(selector, index = 0, activate = true) {
  const point = await evaluate(
    `(() => {const node=document.querySelectorAll(${JSON.stringify(selector)})[${index}];if(!node)throw new Error('Pointer target is missing');const r=node.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,visible:node.contains(document.elementFromPoint(x,y))};})()`,
  );
  assert.equal(
    point.visible,
    true,
    "The pointer target must be visible and unobstructed",
  );
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: point.x,
    y: point.y,
  });
  if (!activate) return;
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: point.x,
    y: point.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: point.x,
    y: point.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
}
async function wheelCanvas(deltaY) {
  const point = await evaluate(
    "(() => {const r=document.querySelector('.glide-main-canvas').getBoundingClientRect();return {x:r.x+r.width*0.65,y:r.y+r.height*0.6};})()",
  );
  await send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...point,
    deltaX: 0,
    deltaY,
  });
  await delay(220);
}
async function viewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(220);
}
async function preference(value) {
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
  await evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
const downloadPath = resolve(
  process.env.STASH_DOWNLOAD_PATH ?? ".tmp/downloads-20",
  target.id,
);
await mkdir(downloadPath, { recursive: true });
const browserSocket = new WebSocket(browser.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  browserSocket.onopen = resolve;
  browserSocket.onerror = reject;
});
const downloads = [];
const browserPending = new Map();
let browserId = 0;
browserSocket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callback = browserPending.get(message.id);
    if (!callback) return;
    browserPending.delete(message.id);
    if (message.error)
      callback.reject(new Error(JSON.stringify(message.error)));
    else callback.resolve(message.result);
  } else if (message.method === "Browser.downloadWillBegin")
    downloads.push({ ...message.params, state: "inProgress" });
  else if (message.method === "Browser.downloadProgress") {
    const current = downloads.find((item) => item.guid === message.params.guid);
    if (current) Object.assign(current, message.params);
  }
};
function sendBrowser(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++browserId;
    browserPending.set(id, { resolve, reject });
    browserSocket.send(JSON.stringify({ id, method, params }));
  });
}
async function until(check, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function navigate(url) {
  contextId = undefined;
  await send("Page.navigate", { url });
  const requested = new URL(url);
  const page = requested.searchParams.get("page") ?? "1";
  await waitFor(
    `location.pathname === ${JSON.stringify(requested.pathname)} && (new URL(location.href).searchParams.get('page') ?? '1') === ${JSON.stringify(page)} && document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')`,
    "image list",
  );
}
async function open(index = 0) {
  await click(".image-card .preview-button button", index);
  await waitFor(
    "document.querySelector('.glide-fullscreen-btn') && document.querySelector('.glide-main-media')",
    "viewer",
  );
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "viewer and history cleanup",
  );
}
async function key(key, code, number) {
  for (const type of ["keyDown", "keyUp"])
    await send("Input.dispatchKeyEvent", {
      type,
      key,
      code,
      windowsVirtualKeyCode: number,
    });
}
async function state() {
  return evaluate(
    `(() => { const viewer=document.querySelector('.glide-image-viewer'), button=document.querySelector('.glide-fullscreen-btn'), canvas=document.querySelector('.glide-main-canvas'), image=document.querySelector('.glide-main-media'); const r=canvas?.getBoundingClientRect(); return {open:!!viewer, owns:document.fullscreenElement===viewer && !!viewer, fullscreen:!!document.fullscreenElement, button:button?.getAttribute('aria-pressed'), disabled:button?.disabled, position:document.querySelector('.glide-counter')?.textContent, information:viewer?.classList.contains('glide-information-open'), transform:image?.style.transform, percent:document.querySelector('.glide-tool-scale')?.textContent, canvas:r?{width:r.width,height:r.height}:null, dialog:document.querySelector('.glide-browser-dialog')?.textContent, focused:document.activeElement?.className}; })()`,
  );
}
async function listenerCounts() {
  const counts = {};
  for (const [expression, types] of [
    ["document", ["fullscreenchange", "keydown", "keyup", "keypress"]],
    [
      "window",
      [
        "resize",
        "popstate",
        "pagehide",
        "blur",
        "pointermove",
        "pointerup",
        "pointercancel",
      ],
    ],
  ]) {
    const remote = await send("Runtime.evaluate", { expression, contextId });
    const { listeners } = await send("DOMDebugger.getEventListeners", {
      objectId: remote.result.objectId,
    });
    counts[expression] = Object.fromEntries(
      types.map((type) => [
        type,
        listeners.filter((item) => item.type === type).length,
      ]),
    );
    await send("Runtime.releaseObject", { objectId: remote.result.objectId });
  }
  return counts;
}
let embeddingServer;
let embeddingUrl;
async function embedded(allowed) {
  if (!embeddingServer) {
    embeddingServer = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        "<!doctype html><title>Fullscreen embedding test</title><body></body>",
      );
    });
    await new Promise((resolve) =>
      embeddingServer.listen(0, "127.0.0.1", resolve),
    );
    embeddingUrl = `http://127.0.0.1:${embeddingServer.address().port}`;
  }
  contextId = undefined;
  await sendBrowser("Target.closeTarget", { targetId: target.id });
  socket.onmessage = null;
  socket.close();
  contexts.clear();
  target = await (
    await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })
  ).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  socket.onmessage = onPageMessage;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.bringToFront");
  await viewport(1440, 900);
  await send("Page.navigate", { url: embeddingUrl });
  await waitFor(
    `location.origin === ${JSON.stringify(embeddingUrl)} && document.readyState === 'complete'`,
    "same-site embedding parent",
  );
  await evaluate(
    `(() => { document.querySelector('#glide-test-frame')?.remove(); const frame=document.createElement('iframe'); frame.id='glide-test-frame'; frame.allow=${JSON.stringify(allowed ? "fullscreen *" : "fullscreen 'none'")}; frame.src=${JSON.stringify(`${host}/images?sortby=title&sortdir=asc&perPage=25`)}; frame.style.cssText='position:fixed;inset:40px auto auto 40px;width:1000px;height:700px;z-index:2147483647;border:1px solid gray;background:#090a0c'; document.body.appendChild(frame); })()`,
  );
  let frame;
  await until(async () => {
    const { frameTree } = await send("Page.getFrameTree");
    frame = frameTree.childFrames?.find((item) =>
      item.frame.url.startsWith(`${host}/images`),
    )?.frame;
    return frame && contexts.has(frame.id);
  }, "embedded execution context");
  contextId = contexts.get(frame.id);
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "embedded image list",
  );
}
const results = [];
let phase = "startup";
const report = (passed, error) => ({
  passed,
  candidate: process.env.STASH_SMOKE_SHA,
  host,
  browser: browser.Browser,
  phase,
  error,
  results,
  downloads,
  exceptions,
  mutations,
  downloadPath,
  scope:
    "Read-only implementation smoke; CDP input is not formal platform or physical system gesture acceptance",
});
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.bringToFront");
  await send("Network.enable");
  await viewport(1440, 900);
  await preference("no-preference");
  await sendBrowser("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath,
    eventsEnabled: true,
  });
  await navigate(`${host}/images?sortby=title&sortdir=asc&perPage=25`);
  phase = "native fullscreen button, F, and system exit";
  await open();
  await waitFor(
    "document.querySelector('.glide-tool-scale')?.textContent !== '—'",
    "qualified image geometry",
  );
  const inputBefore = await state();
  await wheelCanvas(-100);
  const inputZoomed = await state();
  if (inputZoomed.percent === inputBefore.percent) await wheelCanvas(100);
  const before = await state();
  assert.notEqual(
    before.percent,
    inputBefore.percent,
    "Native canvas wheel must change image zoom before fullscreen",
  );
  assert.equal(before.disabled, false);
  await pointer(".glide-fullscreen-btn");
  await waitFor(
    "document.fullscreenElement === document.querySelector('.glide-image-viewer') && document.querySelector('.glide-fullscreen-btn')?.getAttribute('aria-pressed') === 'true'",
    "native fullscreen event",
  );
  await screenshot("01-native-fullscreen");
  const entered = await state();
  await key("f", "KeyF", 70);
  await waitFor(
    "!document.fullscreenElement && document.querySelector('.glide-image-viewer')",
    "F exits only fullscreen",
  );
  await key("f", "KeyF", 70);
  await waitFor(
    "document.fullscreenElement === document.querySelector('.glide-image-viewer')",
    "F enters fullscreen",
  );
  await key("Escape", "Escape", 27);
  await delay(250);
  const escapedState = await state();
  let escapeEvidence = "CDP Escape exited native fullscreen";
  if (escapedState.fullscreen) {
    escapeEvidence =
      "CDP Escape did not reach browser system exit; native exitFullscreen used for fullscreenchange coverage";
    await evaluate("document.exitFullscreen()");
  }
  await waitFor(
    "!document.fullscreenElement && document.querySelector('.glide-image-viewer')",
    "system fullscreen exit keeps viewer",
  );
  const exited = await state();
  assert.equal(exited.position, before.position);
  assert.equal(exited.information, before.information);
  assert.deepEqual(exited.canvas, before.canvas);
  assert.equal(exited.percent, before.percent);
  await key("Escape", "Escape", 27);
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "subsequent Escape closes viewer",
  );
  results.push({
    case: phase,
    inputBefore,
    inputZoomed,
    before,
    entered,
    escapedState,
    exited,
    escapeEvidence,
  });
  phase = "close ownership and interrupted native requests";
  await open();
  await click(".glide-fullscreen-btn");
  await waitFor(
    "document.fullscreenElement === document.querySelector('.glide-image-viewer')",
    "owned fullscreen",
  );
  await close();
  await waitFor("!document.fullscreenElement", "close exits owned fullscreen");
  await open();
  await evaluate(
    "(() => { const foreign=document.createElement('div'); foreign.id='glide-foreign-fullscreen'; foreign.textContent='Foreign fullscreen owner'; document.body.appendChild(foreign); return foreign.requestFullscreen(); })()",
  );
  await close();
  assert.equal(
    await evaluate("document.fullscreenElement?.id"),
    "glide-foreign-fullscreen",
  );
  await evaluate(
    "document.exitFullscreen().then(() => document.querySelector('#glide-foreign-fullscreen')?.remove())",
  );
  await open();
  await evaluate(
    "document.querySelector('.glide-fullscreen-btn').click(); document.querySelector('.glide-close-btn').click()",
  );
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer && !document.fullscreenElement",
    "interrupted request cleanup",
  );
  await delay(500);
  assert.equal((await state()).open, false);
  results.push({ case: phase, passed: true });
  phase = "native primary-file downloads";
  const inventory = await evaluate(
    `fetch('/graphql',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'query DownloadFixtures { findImages(filter:{page:1,per_page:1000,sort:"title",direction:ASC}) { count images { id title paths { image } visual_files { __typename ... on ImageFile { id path basename size width height } ... on VideoFile { id path basename size width height } } } } }'})}).then(r=>r.json())`,
  );
  assert.equal(inventory.errors, undefined, JSON.stringify(inventory.errors));
  const fixtures = inventory.data.findImages.images;
  const chosen = [
    [
      "image",
      (file) =>
        file.__typename === "ImageFile" && !/\.gif$/i.test(file.basename),
    ],
    ["gif", (file) => /\.gif$/i.test(file.basename)],
    [
      "video",
      (file) =>
        file.__typename === "VideoFile" && !/\.gif$/i.test(file.basename),
    ],
  ];
  for (const [kind, matches] of chosen) {
    const index = fixtures.findIndex(
      (image) =>
        image.paths.image &&
        image.visual_files[0] &&
        image.visual_files[0].size <= 16 * 1024 * 1024 &&
        matches(image.visual_files[0]),
    );
    if (index < 0) {
      results.push({
        case: `${phase}: ${kind}`,
        covered: false,
        reason:
          "No existing primary file under 16 MiB in the inspected inventory; no fixture was written",
      });
      continue;
    }
    const image = fixtures[index],
      file = image.visual_files[0];
    await navigate(
      `${host}/images?sortby=title&sortdir=asc&perPage=25&page=${Math.floor(index / 25) + 1}`,
    );
    await open(index % 25);
    await waitFor(
      "document.querySelector('.glide-menu-toggle')",
      "download menu",
    );
    await click(".glide-menu-toggle");
    await waitFor(
      "[...document.querySelectorAll('.glide-menu-panel button')].some(node => node.querySelector('.tabler-icon-download') && !node.disabled)",
      "ready original download",
    );
    const displayedId = await evaluate(
      "new URL(document.querySelector('.glide-information-title').href).pathname.split('/').filter(Boolean).pop()",
    );
    assert.equal(displayedId, image.id);
    const prior = await state(),
      start = downloads.length;
    await evaluate(
      "(() => { const button=[...document.querySelectorAll('.glide-menu-panel button')].find(node=>node.querySelector('.tabler-icon-download')); if(!button || button.disabled) throw new Error('Download action is unavailable'); button.focus();button.click(); })()",
    );
    await until(
      () =>
        downloads
          .slice(start)
          .some(
            (item) => item.state === "completed" || item.state === "canceled",
          ),
      "native download completion",
    );
    const download = downloads
      .slice(start)
      .find((item) => item.state === "completed");
    assert.ok(download, "Browser must report an actual completed download");
    assert.equal(
      new URL(download.url).pathname,
      new URL(image.paths.image).pathname,
    );
    assert.equal(download.suggestedFilename, file.basename);
    const downloaded = await readFile(resolve(downloadPath, file.basename));
    const original = await readFile(file.path);
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    assert.equal(hash(downloaded), hash(original));
    assert.equal(downloaded.byteLength, file.size);
    const after = await state();
    assert.equal(after.position, prior.position);
    assert.equal(after.dialog, undefined);
    await screenshot(`02-download-${kind}`);
    results.push({
      case: `${phase}: ${kind}`,
      covered: true,
      imageId: image.id,
      fileId: file.id,
      filename: file.basename,
      sourcePath: file.path,
      downloadedPath: resolve(downloadPath, file.basename),
      bytes: downloaded.byteLength,
      sha256: hash(downloaded),
      browser: download,
    });
    await close();
  }
  phase = "allowed fullscreen embedding";
  await embedded(true);
  await open();
  await waitFor(
    "document.querySelector('.glide-tool-scale')?.textContent !== '—' && document.querySelector('.glide-main-media')?.style.transform",
    "embedded image geometry",
  );
  const embeddedBefore = await state();
  await click(".glide-fullscreen-btn");
  await waitFor(
    "document.fullscreenElement === document.querySelector('.glide-image-viewer')",
    "allowed embedded fullscreen",
  );
  await screenshot("03-embedding-allowed");
  const embeddedEntered = await state();
  await close();
  await waitFor(
    "!document.fullscreenElement",
    "embedded close exits fullscreen",
  );
  results.push({
    case: phase,
    before: embeddedBefore,
    entered: embeddedEntered,
  });
  phase = "denied fullscreen embedding and focus-preserving retry";
  await embedded(false);
  await open();
  await waitFor(
    "document.querySelector('.glide-tool-scale')?.textContent !== '—' && document.querySelector('.glide-main-media')?.style.transform",
    "denied frame image geometry",
  );
  const deniedBefore = await state();
  assert.equal(deniedBefore.disabled, false);
  await click(".glide-fullscreen-btn");
  await waitFor(
    "document.querySelector('.glide-browser-dialog')?.open",
    "permission failure dialog",
  );
  const denied = await state();
  assert.match(denied.dialog, /嵌入|embedding/i);
  assert.equal(denied.fullscreen, false);
  await screenshot("04-embedding-denied-dialog");
  await click(".glide-browser-dialog button");
  await waitFor(
    "!document.querySelector('.glide-browser-dialog')",
    "dismissed permission dialog",
  );
  const restored = await state();
  assert.equal(restored.position, deniedBefore.position);
  assert.equal(restored.transform, deniedBefore.transform);
  assert.equal(restored.information, deniedBefore.information);
  assert.ok(restored.focused.includes("glide-fullscreen-btn"));
  await click(".glide-fullscreen-btn");
  await waitFor(
    "document.querySelector('.glide-browser-dialog')?.open",
    "retry failure dialog",
  );
  await click(".glide-browser-dialog button");
  await close();
  results.push({
    case: phase,
    before: deniedBefore,
    denied,
    restored,
    retry: true,
  });
  phase = "twenty fullscreen session cleanup cycles";
  contextId = undefined;
  await evaluate("document.querySelector('#glide-test-frame')?.remove()");
  await navigate(`${host}/images?sortby=title&sortdir=asc&perPage=25`);
  await open();
  await close();
  const baseline = await listenerCounts(),
    cycles = [];
  for (let index = 0; index < 20; index += 1) {
    await open();
    await click(".glide-fullscreen-btn");
    await waitFor(
      "document.fullscreenElement === document.querySelector('.glide-image-viewer')",
      "cycle native fullscreen",
    );
    await close();
    await waitFor("!document.fullscreenElement", "cycle native exit");
    const current = await listenerCounts();
    assert.deepEqual(current, baseline);
    cycles.push({ cycle: index + 1, listeners: current });
  }
  results.push({ case: phase, baseline, cycles });
  assert.deepEqual(mutations, []);
  assert.deepEqual(exceptions, []);
  await writeFile(
    `${output}/20-smoke-report.json`,
    JSON.stringify(report(true), null, 2),
  );
  console.log(JSON.stringify(report(true), null, 2));
} catch (error) {
  const failure = report(false, String(error?.stack ?? error));
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/20-smoke-report.json`,
    JSON.stringify(failure, null, 2),
  );
  console.error(JSON.stringify(failure, null, 2));
  process.exitCode = 1;
} finally {
  await sendBrowser("Target.closeTarget", { targetId: target.id }).catch(
    () => {},
  );
  socket.close();
  browserSocket.close();
  if (embeddingServer) {
    const closed = new Promise((resolve) => embeddingServer.close(resolve));
    embeddingServer.closeAllConnections();
    await closed;
  }
}
