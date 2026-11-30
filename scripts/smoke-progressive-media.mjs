import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9990";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9224";
const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/03-evidence";
const cardIndex = Number(process.env.STASH_SMOKE_CARD_INDEX ?? "0");
assert.ok(Number.isSafeInteger(cardIndex) && cardIndex >= 0);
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
let mode = "normal";
const pending = new Map();
const held = new Map();
const requests = [];
const cancelled = [];
const exceptions = [];
const results = [];
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    if (message.error)
      callbacks.reject(new Error(JSON.stringify(message.error)));
    else callbacks.resolve(message.result);
  } else if (message.method === "Fetch.requestPaused") {
    const request = message.params;
    const path = new URL(request.request.url).pathname;
    const kind = path.endsWith("/thumbnail") ? "thumbnail" : "original";
    requests.push({ path, kind, mode, networkId: request.networkId });
    if (mode === "hold-original" && kind === "original")
      held.set(request.requestId, request.networkId);
    else if (mode === "fail-both" || mode === `fail-${kind}`)
      void send("Fetch.failRequest", {
        requestId: request.requestId,
        errorReason: "Failed",
      }).catch(() => {});
    else
      void send("Fetch.continueRequest", {
        requestId: request.requestId,
      }).catch(() => {});
  } else if (message.method === "Network.loadingFailed") {
    cancelled.push({
      requestId: message.params.requestId,
      cancelled: message.params.canceled,
      error: message.params.errorText,
    });
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(
      message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text,
    );
  }
};
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails)
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text,
    );
  return result.result.value;
}
async function until(check, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const waitFor = (expression, label) =>
  until(() => evaluate(`Boolean(${expression})`), label);
const image = "document.querySelector('.glide-main-media')";
const retry = "document.querySelector('.glide-retry-message')";
const imageReady = `${image}?.naturalWidth > 0 && !${image}?.classList.contains('glide-placeholder')`;
const currentId =
  "document.querySelector('.glide-media-feedback')?.getAttribute('data-image-id')";
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
async function releaseHeld() {
  const ids = [...held.keys()];
  held.clear();
  for (const requestId of ids)
    await send("Fetch.continueRequest", { requestId }).catch(() => {});
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
let beforeHistory;
async function open() {
  beforeHistory = await evaluate("JSON.stringify(history.state)");
  requests.length = 0;
  await evaluate(
    `document.querySelectorAll('.image-card .preview-button button')[${cardIndex}].click()`,
  );
  await waitFor("document.querySelector('.glide-image-viewer')", "viewer");
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    `!document.querySelector('.glide-image-viewer') && JSON.stringify(history.state) === ${JSON.stringify(beforeHistory)}`,
    "viewer and history cleanup",
  );
  await releaseHeld();
}
async function dimensions() {
  return evaluate(
    `({width:${image}.naturalWidth,height:${image}.naturalHeight})`,
  );
}
const count = (kind) =>
  requests.filter((request) => request.kind === kind).length;
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.navigate", {
    url: `${host}/images?sortby=path&sortdir=asc&perPage=25`,
  });
  await waitFor(
    `document.readyState === 'complete' && document.querySelectorAll('.image-card .preview-button button').length > ${Math.max(1, cardIndex)}`,
    "host image list",
  );
  await send("Fetch.enable", {
    patterns: [
      { urlPattern: `${host}/image/*/image*`, requestStage: "Request" },
      { urlPattern: `${host}/image/*/thumbnail*`, requestStage: "Request" },
    ],
  });

  mode = "hold-original";
  await open();
  await until(() => held.size > 0, "held original");
  await waitFor(imageReady, "low resolution thumbnail");
  const low = await dimensions();
  const firstLowSource = await evaluate(`${image}.src`);
  await screenshot("03-thumbnail-desktop");
  mode = "normal";
  await releaseHeld();
  await waitFor(
    `${imageReady} && ${image}.complete && ${image}.src !== ${JSON.stringify(firstLowSource)}`,
    "decoded original",
  );
  await until(() => count("original") === 1, "single original download");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const high = await dimensions();
  assert.ok(high.width >= low.width && high.height >= low.height);
  await screenshot("03-original-desktop");
  results.push({
    name: "thumbnail-to-decoded-original",
    low,
    high,
    requests: [...requests],
  });
  await close();

  mode = "fail-original";
  await open();
  await waitFor(
    `${imageReady} && ${retry}`,
    "original failure with visible thumbnail",
  );
  const lowSource = await evaluate(`${image}.src`);
  assert.equal(count("original"), 1);
  await screenshot("03-original-failure-desktop");
  mode = "hold-original";
  await click(".glide-retry-message");
  await until(() => held.size > 0, "original retry request");
  assert.equal(await evaluate(`${image}.src`), lowSource);
  assert.equal(await evaluate(`${retry}.disabled`), true);
  assert.equal(
    await evaluate(
      "document.querySelector('.glide-close-btn').disabled || document.querySelector('.glide-nav-right').disabled",
    ),
    false,
  );
  mode = "normal";
  await releaseHeld();
  await waitFor(`!${retry} && ${imageReady}`, "original retry recovery");
  assert.equal(count("thumbnail"), 1);
  assert.equal(count("original"), 2);
  results.push({
    name: "local-original-retry",
    thumbnailRequests: count("thumbnail"),
    originalRequests: count("original"),
    lowResolutionRetained: true,
  });
  await close();

  mode = "fail-thumbnail";
  await open();
  await waitFor(
    `${imageReady} && ${retry}`,
    "thumbnail failure with decoded original",
  );
  assert.equal(count("original"), 1);
  mode = "normal";
  await click(".glide-retry-message");
  await waitFor(`!${retry} && ${imageReady}`, "thumbnail retry recovery");
  assert.equal(count("thumbnail"), 2);
  assert.equal(count("original"), 1);
  results.push({
    name: "local-thumbnail-retry",
    thumbnailRequests: count("thumbnail"),
    originalRequests: count("original"),
  });
  await close();

  mode = "fail-both";
  await open();
  const combinedLabels = [
    "图片加载失败，点击重试",
    "圖片載入失敗，點擊重試",
    "Image loading failed. Click to retry.",
  ];
  await waitFor(
    `${JSON.stringify(combinedLabels)}.includes(${retry}?.textContent) && ${image}?.classList.contains('glide-placeholder')`,
    "combined failure placeholder",
  );
  assert.equal(
    await evaluate("document.querySelectorAll('.glide-retry-message').length"),
    1,
  );
  const combinedMessage = await evaluate(`${retry}.textContent`);
  await screenshot("03-combined-failure-desktop");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await screenshot("03-combined-failure-narrow-chrome");
  const fits = await evaluate(
    `(() => {const box=${retry}.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight;})()`,
  );
  assert.equal(fits, true);
  mode = "normal";
  await click(".glide-retry-message");
  await waitFor(`!${retry} && ${imageReady}`, "combined retry recovery");
  assert.equal(count("original"), 2);
  assert.equal(count("thumbnail"), 2);
  results.push({
    name: "combined-retry-and-narrow-layout",
    message: combinedMessage,
    fits,
    originalRequests: count("original"),
    thumbnailRequests: count("thumbnail"),
  });
  await close();
  await send("Emulation.clearDeviceMetricsOverride");

  mode = "hold-original";
  await open();
  await until(() => held.size > 0, "pending original at close");
  await waitFor(imageReady, "thumbnail at close");
  const closingIds = [...held.values()];
  await close();
  await until(
    () =>
      closingIds.every((id) =>
        cancelled.some(
          (request) => request.requestId === id && request.cancelled,
        ),
      ),
    "native close cancellation",
  );
  results.push({
    name: "close-cancels-original",
    requests: closingIds,
    cancelled: true,
  });

  mode = "hold-original";
  await open();
  await until(() => held.size > 0, "pending original before navigation");
  await waitFor(imageReady, "thumbnail before navigation");
  const previousId = await evaluate(currentId);
  const navigationIds = [...held.values()];
  mode = "normal";
  await click(".glide-nav-right");
  await releaseHeld();
  await waitFor(
    `${currentId} !== ${JSON.stringify(previousId)} && ${imageReady}`,
    "next image",
  );
  await until(
    () =>
      navigationIds.every((id) =>
        cancelled.some(
          (request) => request.requestId === id && request.cancelled,
        ),
      ),
    "native navigation cancellation",
  );
  results.push({
    name: "navigation-rejects-old-original",
    previousId,
    currentId: await evaluate(currentId),
    cancelled: true,
  });
  await close();

  assert.deepEqual(exceptions, []);
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    host,
    cardIndex,
    results,
    exceptions,
    scope:
      "Ticket 03 real-host progressive-image smoke with CDP network failures; no media or metadata writes; not formal platform acceptance.",
  };
  await writeFile(
    `${output}/03-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await screenshot("03-smoke-failure");
  const diagnostic = await evaluate(
    "({path:location.pathname,text:document.querySelector('.glide-image-viewer')?.innerText,viewers:document.querySelectorAll('.glide-image-viewer').length})",
  );
  await writeFile(
    `${output}/03-smoke-failure.json`,
    JSON.stringify(
      {
        error: String(error),
        mode,
        diagnostic,
        requests,
        cancelled,
        exceptions,
        results,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await releaseHeld();
  await send("Fetch.disable").catch(() => {});
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`);
}
