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
const mutations = [];
let id = 0;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.reject(new Error(JSON.stringify(message.error)));
    else call.resolve(message.result);
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(message.params.exceptionDetails.text);
  } else if (
    message.method === "Network.requestWillBeSent" &&
    message.params.request.postData
  ) {
    try {
      const operation = JSON.parse(message.params.request.postData);
      if (/^\s*mutation\b/.test(operation.query ?? ""))
        mutations.push(operation.operationName);
    } catch {
      /* Ignore unrelated bodies. */
    }
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const current = ++id;
    pending.set(current, { resolve, reject });
    socket.send(JSON.stringify({ id: current, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${expression}`);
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
  await send("Page.navigate", {
    url: `${host}/images?sortby=path&sortdir=asc&perPage=25`,
  });
  await waitFor("document.querySelector('.image-card .preview-button button')");
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  const controller = "PluginApi[Symbol.for('glide-image-viewer.installation')]";
  await waitFor(
    `${controller}.getSession()?.getSnapshot().media.display === 'original'`,
  );
  const before = await evaluate(
    `(() => {const session=${controller}.getSession(); window.__glide03AuditSession=session; const state=session.getSnapshot(); return {imageId:state.image.id,display:state.media.display,resources:state.media.resources};})()`,
  );
  assert.equal(before.display, "original");
  assert.ok(before.resources.thumbnailBytes > 0);
  assert.ok(before.resources.originalBytes > 0);
  assert.equal(before.resources.originalDecodedBytes, 7845120);
  await evaluate("document.querySelector('.glide-close-btn').click()");
  await waitFor(
    `!${controller}.getSession() && window.__glide03AuditSession.getSnapshot().status === 'closed' && !document.querySelector('.glide-image-viewer')`,
  );
  const after = await evaluate(
    "(() => {const state=window.__glide03AuditSession.getSnapshot(); return {status:state.status,url:state.media.url,resources:state.media.resources,viewerImages:document.querySelectorAll('.glide-image-viewer img').length};})()",
  );
  assert.equal(after.url, null);
  assert.equal(after.viewerImages, 0);
  assert.deepEqual(after.resources, {
    thumbnailBytes: 0,
    thumbnailDecodedBytes: 0,
    originalBytes: 0,
    originalDecodedBytes: 0,
    currentOriginalOversized: false,
    pendingRequests: 0,
    pendingDecodes: 0,
  });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  const report = {
    date: new Date().toISOString(),
    before,
    after,
    exceptions,
    mutations,
    scope:
      "Real-host public session ownership counters and removed viewer DOM; not browser heap or animated-frame memory.",
  };
  await writeFile(
    `${output}/03-resource-release.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await evaluate("delete window.__glide03AuditSession").catch(() => {});
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`);
}
