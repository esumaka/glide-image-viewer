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
const imageQueries = [];
const cancelledRequests = [];
let lastImageRequestId;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    if (message.error)
      callbacks.reject(new Error(JSON.stringify(message.error)));
    else callbacks.resolve(message.result);
  } else if (
    message.method === "Network.requestWillBeSent" &&
    message.params.request.postData
  ) {
    try {
      const operation = JSON.parse(message.params.request.postData);
      if (operation.operationName === "FindImages") {
        imageQueries.push(operation.variables);
        lastImageRequestId = message.params.requestId;
      }
    } catch {
      /* Ignore unrelated request bodies. */
    }
  } else if (message.method === "Network.loadingFailed") {
    cancelledRequests.push({
      requestId: message.params.requestId,
      canceled: message.params.canceled,
      errorText: message.params.errorText,
    });
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(
      message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text,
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
async function waitFor(expression, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}

const results = [];
let entryHistoryState;
const counter = "document.querySelector('.glide-counter')?.textContent";
async function expectPosition(position, count) {
  await waitFor(
    `${counter} === '${position}/${count}'`,
    `position ${position}/${count}`,
  );
}
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
async function jump(position) {
  await click(".glide-counter");
  await evaluate(
    `(() => { const input = document.querySelector('.glide-jump-input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${position}'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  await evaluate("document.querySelector('.glide-jump-panel').requestSubmit()");
}
async function open(path, index = 0) {
  await send("Page.navigate", { url: `${host}${path}` });
  await waitFor(
    `location.pathname === ${JSON.stringify(new URL(path, host).pathname)} && (new URLSearchParams(location.search).get('p') || '1') === ${JSON.stringify(new URL(path, host).searchParams.get("p") || "1")} && document.readyState === 'complete' && document.querySelectorAll('.image-card .preview-button button').length > ${index}`,
    "host image list",
  );
  imageQueries.length = 0;
  entryHistoryState = await evaluate("JSON.stringify(history.state)");
  await evaluate(
    `document.querySelectorAll('.image-card .preview-button button')[${index}].click()`,
  );
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "main image",
  );
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    `!document.querySelector('.glide-image-viewer') && JSON.stringify(history.state) === ${JSON.stringify(entryHistoryState)}`,
    "viewer and history cleanup",
  );
}
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await open("/images?disp=0&sortby=title&perPage=100&p=3", 16);
  const count = await evaluate(
    "Number(document.querySelector('.glide-counter-total').textContent)",
  );
  assert.ok(count >= 300);
  await expectPosition(217, count);
  const openedHistory = await evaluate(
    "({ length: history.length, state: JSON.stringify(history.state) })",
  );
  assert.equal(
    imageQueries.length,
    0,
    "The entry page must not be requested again",
  );
  await click(".glide-nav-right");
  await expectPosition(218, count);
  assert.equal(imageQueries.length, 0, "Cached navigation must not query");
  await jump(count);
  await expectPosition(count, count);
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "last image",
  );
  assert.deepEqual(
    imageQueries.map((value) => [value.filter.page, value.filter.per_page]),
    [[Math.ceil(count / 50), 50]],
  );
  await screenshot("02-navigation-desktop");
  await jump(0);
  await waitFor(
    "document.querySelector('.glide-action-indicator')?.textContent.includes('1–')",
    "invalid position range",
  );
  await expectPosition(count, count);
  await evaluate(
    "document.querySelector('.glide-jump-input').dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}))",
  );
  await click(".glide-nav-right");
  await expectPosition(1, count);
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "wrapped first image",
  );
  const queriedBeforeReturn = imageQueries.length;
  await click(".glide-nav-left");
  await expectPosition(count, count);
  assert.equal(
    imageQueries.length,
    queriedBeforeReturn,
    "The last page must still be cached",
  );
  assert.deepEqual(
    await evaluate(
      "({ length: history.length, state: JSON.stringify(history.state) })",
    ),
    openedHistory,
    "Navigation must reuse the same history lease",
  );
  results.push({
    name: "host-page-100",
    entryPosition: 217,
    count,
    directLastPage: Math.ceil(count / 50),
    wraps: true,
    invalidRange: true,
    imageQueries: structuredClone(imageQueries),
  });
  await close();

  await open("/images?disp=0&sortby=random_12345&perPage=25&p=2");
  await expectPosition(26, count);
  assert.equal(imageQueries.length, 0);
  await click(".glide-nav-left");
  await expectPosition(25, count);
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "partial page fill",
  );
  assert.equal(imageQueries[0]?.filter.page, 1);
  assert.equal(imageQueries[0]?.filter.per_page, 50);
  assert.equal(imageQueries[0]?.filter.sort, "random_12345");
  await jump(51);
  await expectPosition(51, count);
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "random next page",
  );
  assert.equal(imageQueries[1]?.filter.sort, "random_12345");
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "ArrowRight",
    code: "ArrowRight",
    windowsVirtualKeyCode: 39,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "ArrowRight",
    code: "ArrowRight",
    windowsVirtualKeyCode: 39,
  });
  await expectPosition(52, count);
  results.push({
    name: "partial-page-random",
    entryPosition: 26,
    partialPageFilled: true,
    keyboardPosition: 52,
    imageQueries: structuredClone(imageQueries),
  });
  const beforeCancel = imageQueries.length;
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 5000,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await jump(151);
  const cancelDeadline = Date.now() + 10000;
  while (imageQueries.length === beforeCancel && Date.now() < cancelDeadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(
    imageQueries.length > beforeCancel,
    "The pending data request must start",
  );
  const cancelledId = lastImageRequestId;
  await close();
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  const cancellationDeadline = Date.now() + 5000;
  while (
    !cancelledRequests.some((value) => value.requestId === cancelledId) &&
    Date.now() < cancellationDeadline
  )
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(
    cancelledRequests.some(
      (value) => value.requestId === cancelledId && value.canceled === true,
    ),
    "Closing must abort the browser GraphQL fetch",
  );
  results.push({
    name: "native-data-cancellation",
    requestId: cancelledId,
    loadingFailed: cancelledRequests.find(
      (value) => value.requestId === cancelledId,
    ),
  });

  await open("/images?disp=0&sortby=title&perPage=25");
  await send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await jump(151);
  await waitFor(
    "document.querySelector('.glide-retry-message:not(:disabled)')",
    "local data failure",
  );
  const failureMessage = await evaluate(
    "document.querySelector('.glide-retry-message').textContent",
  );
  await screenshot("02-data-failure-desktop");
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await click(".glide-retry-message");
  await expectPosition(151, count);
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0 && !document.querySelector('.glide-retry-message')",
    "data retry recovery",
  );
  results.push({
    name: "network-failure-and-local-retry",
    failureMessage,
    recoveredPosition: 151,
    imageQueries: structuredClone(imageQueries),
  });
  await close();

  for (const [name, path] of [
    ["gallery", "/galleries/1?disp=0&sortby=title&perPage=25"],
    ["performer", "/performers/4/images?disp=0&sortby=title&perPage=25"],
  ]) {
    await open(path);
    const total = await evaluate(
      "Number(document.querySelector('.glide-counter-total').textContent)",
    );
    if (total > 25) {
      await jump(26);
      await expectPosition(26, total);
      await waitFor(
        "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
        `${name} next page`,
      );
      assert.equal(imageQueries[0]?.filter.per_page, 50);
      assert.ok(Object.keys(imageQueries[0]?.image_filter ?? {}).length > 0);
    }
    results.push({
      name,
      total,
      nextPage: total > 25,
      imageQueries: structuredClone(imageQueries),
    });
    await close();
  }

  await open("/images?disp=0&sortby=title&perPage=25");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await click(".glide-counter");
  await screenshot("02-jump-narrow-chrome");
  const bounds = await evaluate(
    "(() => { const panel=document.querySelector('.glide-jump-panel').getBoundingClientRect(); return {right:panel.right,bottom:panel.bottom,width:innerWidth,height:innerHeight,navHidden:getComputedStyle(document.querySelector('.glide-nav-zone')).display==='none'}; })()",
  );
  assert.ok(bounds.right <= bounds.width && bounds.bottom <= bounds.height);
  assert.equal(bounds.navHidden, true);
  await close();
  results.push({ name: "narrow-chrome-viewport", ...bounds });
  assert.deepEqual(exceptions, []);
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    host,
    results,
    exceptions,
    scope:
      "Ticket 02 scripted smoke; not formal platform or real ten-thousand-image acceptance.",
  };
  await writeFile(
    `${output}/02-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await screenshot("02-smoke-failure");
  const diagnostic = await evaluate(
    "({url:location.href,text:document.body.innerText.slice(0,3000),counter:document.querySelector('.glide-counter')?.textContent})",
  );
  await writeFile(
    `${output}/02-smoke-failure.json`,
    JSON.stringify(
      { diagnostic, imageQueries, exceptions, error: String(error) },
      null,
      2,
    ),
  );
  throw error;
} finally {
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`);
}
