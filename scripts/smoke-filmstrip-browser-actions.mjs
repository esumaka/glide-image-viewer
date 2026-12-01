import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9991";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9235";

const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/11-joint-evidence";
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
async function state() {
  return evaluate(`(() => {
    const rect = node => { if(!node) return null; const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}; };
    const nav=document.querySelector('.glide-filmstrip');
    const canvas=document.querySelector('.glide-main-canvas');
    const buttons=[...document.querySelectorAll('.glide-filmstrip-item')];
    const selected=buttons.find(node=>node.getAttribute('aria-current')==='true');
    const animations=document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).map(animation=>({time:animation.currentTime,duration:animation.effect.getTiming().duration,easing:animation.effect.getTiming().easing}));
    return {position:Number(document.querySelector('.glide-counter-current')?.textContent),total:Number(document.querySelector('.glide-counter-total')?.textContent),id:document.querySelector('.glide-media-feedback')?.dataset.imageId,canvas:rect(canvas),nav:rect(nav),hidden:nav?.hidden,selected:rect(selected),transform:document.querySelector('.glide-main-media')?.style.transform,animations,mainAnimations:document.getAnimations().filter(animation=>animation.effect?.target===document.querySelector('.glide-main-media')).length,items:buttons.map(node=>({position:Number(node.getAttribute('aria-label').match(/\\d+/)?.[0]),selected:node===selected,rect:rect(node),opacity:Number(getComputedStyle(node).opacity),url:node.querySelector('img').src.slice(0,100),fit:getComputedStyle(node.querySelector('img')).objectFit}))};
  })()`);
}
function near(actual, expected, label, tolerance = 0.05) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}
function centered(value) {
  near(
    value.selected.x + value.selected.width / 2,
    value.canvas.x + value.canvas.width / 2,
    "Filmstrip centerline",
  );
}

const downloadPath = resolve(
  process.env.STASH_DOWNLOAD_PATH ?? ".tmp/downloads-11-joint",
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

async function navigate(path = "/images?disp=0&sortby=title&perPage=25") {
  await send("Page.navigate", { url: `${host}${path}` });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host image list",
  );
}
async function open() {
  await click(".image-card .preview-button button");
  await waitFor(
    "document.querySelector('.glide-filmstrip') && document.querySelector('.glide-main-media')?.style.transform.includes('scale(')",
    "viewer and measured filmstrip",
  );
  await delay(150);
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "viewer cleanup",
  );
}
const results = [];
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.bringToFront");
  await send("Network.enable");
  await sendBrowser("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath,
    eventsEnabled: true,
  });
  await viewport(1440, 900);
  await navigate();
  await open();
  await pointer(".glide-filmstrip-item", 1);
  await waitFor(
    "Number(document.querySelector('.glide-counter-current')?.textContent)===2 && document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-filmstrip')).length===0",
    "filmstrip selection settles",
  );
  const before = await state();
  centered(before);
  await pointer(".glide-fullscreen-btn");
  await waitFor(
    "document.fullscreenElement===document.querySelector('.glide-image-viewer') && document.querySelector('.glide-fullscreen-btn')?.getAttribute('aria-pressed')==='true'",
    "native fullscreen owns viewer",
  );
  await viewport(1024, 768);
  await waitFor(
    "document.querySelector('.glide-filmstrip')?.style.getPropertyValue('--glide-filmstrip-height')==='56px'",
    "wide fullscreen layout",
  );
  const wide = await state();
  centered(wide);
  assert.equal(wide.position, 2);
  await screenshot("01-fullscreen-wide");
  await viewport(1023, 768);
  await waitFor(
    "document.querySelector('.glide-filmstrip')?.style.getPropertyValue('--glide-filmstrip-height')==='46px'",
    "narrow fullscreen layout",
  );
  const narrow = await state();
  centered(narrow);
  assert.equal(narrow.position, 2);
  await screenshot("02-fullscreen-narrow");
  results.push({
    case: "native fullscreen geometry and responsive filmstrip",
    passed: true,
    before,
    wide,
    narrow,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "f",
    code: "KeyF",
    windowsVirtualKeyCode: 70,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "f",
    code: "KeyF",
    windowsVirtualKeyCode: 70,
  });
  await waitFor(
    "!document.fullscreenElement && document.querySelector('.glide-image-viewer')",
    "F exits fullscreen only",
  );
  const exited = await state();
  centered(exited);
  assert.equal(exited.position, 2);
  const inventory = await evaluate(
    `fetch('/graphql',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'query JointDownload { findImage(id:"${exited.id}") { id paths { image } visual_files { ... on ImageFile { basename size } ... on VideoFile { basename size } } } }'})}).then(r=>r.json())`,
  );
  assert.equal(inventory.errors, undefined);
  const image = inventory.data.findImage,
    file = image.visual_files[0];
  await click(".glide-menu-toggle");
  await waitFor(
    "[...document.querySelectorAll('.glide-menu-panel button')].some(n=>n.querySelector('.tabler-icon-download')&&!n.disabled)",
    "download current main file",
  );
  await evaluate(
    "[...document.querySelectorAll('.glide-menu-panel button')].find(n=>n.querySelector('.tabler-icon-download')).click()",
  );
  await until(
    () => downloads.some((d) => d.state === "completed"),
    "native download completion",
  );
  const download = downloads.find((d) => d.state === "completed");
  assert.equal(
    new URL(download.url).pathname,
    new URL(image.paths.image).pathname,
  );
  assert.equal(download.suggestedFilename, file.basename);
  const actual = await readFile(resolve(downloadPath, file.basename));
  const original = Buffer.from(
    await (await fetch(image.paths.image)).arrayBuffer(),
  );
  assert.equal(actual.byteLength, file.size);
  assert.deepEqual(actual, original);
  assert.equal((await state()).position, 2);
  await screenshot("03-current-main-file-downloaded");
  results.push({
    case: "download uses filmstrip-selected primary file",
    passed: true,
    imageId: image.id,
    filename: file.basename,
    bytes: actual.byteLength,
    download,
    downloadPath,
  });
  await pointer(".glide-fullscreen-btn");
  await waitFor("!!document.fullscreenElement", "fullscreen before close");
  await close();
  await waitFor(
    "!document.fullscreenElement && document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-filmstrip')).length===0",
    "fullscreen and filmstrip cleanup",
  );
  results.push({
    case: "close drains native fullscreen and filmstrip",
    passed: true,
  });
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  assert.equal(mutations.length, 0, JSON.stringify(mutations));
  await writeFile(
    `${output}/report.json`,
    JSON.stringify({ browser, results, exceptions, mutations }, null, 2),
  );
  console.log(
    JSON.stringify({ passed: results.length, output, exceptions, mutations }),
  );
} catch (error) {
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/report.json`,
    JSON.stringify(
      {
        results,
        exceptions,
        mutations,
        error: String(error),
        state: await state().catch(() => null),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await sendBrowser("Browser.setDownloadBehavior", {
    behavior: "default",
  }).catch(() => {});
  await send("Page.close").catch(() => {});
  browserSocket.close();
  socket.close();
}
