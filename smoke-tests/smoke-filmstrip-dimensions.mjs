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
let nextId = 0;
const pending = new Map();
const exceptions = [];
const mutations = [];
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
      if (/^\s*mutation\b/.test(operation.query ?? ""))
        mutations.push(operation.operationName ?? operation.query);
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
async function viewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(220);
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
// Withhold only metadata dimensions at the external request boundary. The
// original file, native decoder and production session remain real.
let rewrittenFiles = 0;
const interceptions = new Set();
socket.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (message.method !== "Fetch.requestPaused") return;
  const task = (async () => {
    const { requestId, responseStatusCode, responseHeaders } = message.params;
    const response = await send("Fetch.getResponseBody", { requestId });
    const text = response.base64Encoded
      ? Buffer.from(response.body, "base64").toString("utf8")
      : response.body;
    const body = JSON.parse(text);
    const withhold = (value) => {
      if (!value || typeof value !== "object") return;
      if (
        (value.__typename === "ImageFile" ||
          value.__typename === "VideoFile") &&
        "width" in value &&
        "height" in value
      ) {
        value.width = 0;
        value.height = 0;
        rewrittenFiles++;
      }
      for (const child of Object.values(value)) withhold(child);
    };
    withhold(body);
    await send("Fetch.fulfillRequest", {
      requestId,
      responseCode: responseStatusCode,
      responseHeaders: responseHeaders.filter(
        (header) =>
          !["content-length", "content-encoding"].includes(
            header.name.toLowerCase(),
          ),
      ),
      body: Buffer.from(JSON.stringify(body)).toString("base64"),
    });
  })();
  interceptions.add(task);
  void task.finally(() => interceptions.delete(task));
});
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await viewport(390, 844);
  await send("Fetch.enable", {
    patterns: [{ urlPattern: "*/graphql", requestStage: "Response" }],
  });
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25`,
  });
  await waitFor(
    "document.readyState==='complete' && document.querySelectorAll('.image-card .preview-button button').length>1",
    "real host list",
  );
  await click(".image-card .preview-button button", 1);
  const sessionExpression =
    "window.PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
  await waitFor(
    `${sessionExpression}?.getSnapshot().media.dimensions?.width>0`,
    "native original dimensions",
  );
  await waitFor(
    "document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).length===0",
    "late filmstrip widening",
  );
  const value = await evaluate(
    `(() => { const snapshot=${sessionExpression}.getSnapshot();const item=snapshot.filmstrip.items.find(item=>item.position===snapshot.position);return {id:snapshot.image.id,position:snapshot.position,file:snapshot.image.visual_files[0],dimensions:snapshot.media.dimensions,view:snapshot.view,item,height:snapshot.filmstrip.height,canvas:snapshot.canvas};})()`,
  );
  assert.ok(rewrittenFiles > 0);
  assert.equal(value.file.width, 0);
  assert.equal(value.file.height, 0);
  assert.deepEqual(value.dimensions, { width: 1024, height: 768 });
  assert.equal(value.position, 2);
  assert.equal(value.id, "2");
  assert.ok(Math.abs(value.item.width - 61.33333333333333) < 0.00001);
  assert.ok(Math.abs(value.item.x + value.item.width / 2 - 195) < 0.00001);
  assert.equal(value.view.enabled, true);
  await screenshot("decoded-original-dimensions");
  await send("Fetch.disable");
  await Promise.all([...interceptions]);
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer cleanup",
  );
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  assert.equal(mutations.length, 0, JSON.stringify(mutations));
  await writeFile(
    `${output}/report.json`,
    JSON.stringify(
      {
        value,
        rewrittenFiles,
        exceptions,
        mutations,
        fault:
          "Withheld file metadata dimensions in GraphQL responses only; native original decoding is unchanged.",
      },
      null,
      2,
    ),
  );
  console.log("Decoded original dimensions filmstrip smoke passed.");
} catch (error) {
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/failure.json`,
    JSON.stringify(
      { error: String(error), rewrittenFiles, exceptions, mutations },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await send("Fetch.disable").catch(() => {});
  socket.close();
}
