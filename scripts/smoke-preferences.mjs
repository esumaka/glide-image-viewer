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
await writeFile(
  `${output}/target.json`,
  JSON.stringify({ id: target.id, browser: browser.Browser }, null, 2),
);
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
  } else if (message.method === "Network.requestWillBeSent") {
    const body = message.params.request.postData;
    if (!body) return;
    try {
      const operation = JSON.parse(body);
      if (/^\s*mutation\b/.test(operation.query ?? ""))
        mutations.push(operation);
    } catch {
      // Ignore non-GraphQL request bodies.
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
const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
async function waitFor(expression, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function point(selector) {
  return evaluate(
    `(() => {const n=document.querySelector(${JSON.stringify(selector)});if(!n || n.disabled)throw new Error('Control unavailable: '+${JSON.stringify(selector)});const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
}
async function click(selector) {
  const p = await point(selector);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    button: "left",
    clickCount: 1,
    ...p,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
    ...p,
  });
}
async function key(key, code = key, extra = {}) {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    ...extra,
  });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, ...extra });
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
const playButton =
  ".glide-top-toolbar > button[aria-pressed]:not(.glide-information-toggle):not(.glide-fullscreen-btn)";
const report = {
  browser: browser.Browser,
  target: target.id,
  cases: [],
  exceptions,
  mutations,
};
let phase = "startup";
async function state() {
  return evaluate(
    `(() => {const s=${session}.getSnapshot();return {status:s.status,position:s.position,total:s.totalCount,image:s.image?.id,slideshow:s.slideshow,display:s.media.display,video:s.media.video.status,resources:s.media.resources,hidden:document.hidden,extensionOpen:s.extensionOpen,view:s.view}})()`,
  );
}
async function command(value) {
  return evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
}
async function ready() {
  await waitFor(
    `${session}?.getSnapshot().media.display!=='placeholder' && ${session}.getSnapshot().media.status==='ready' && !${session}.getSnapshot().mainSwipe.active`,
    "displayable current image",
  );
}
async function open(query = "") {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25${query ? `&q=${encodeURIComponent(query)}` : ""}`,
  });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "image list",
  );
  const card = await point(".image-card");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...card });
  await delay(300);
  await click(".image-card .preview-button button");
  await waitFor(`${session}?.getSnapshot().canvas`, "viewer");
  await ready();
}
async function close() {
  await evaluate(`window.__lastSlideshowSession=${session}`);
  await command({ type: "close", source: "button" });
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "closed viewer",
  );
}
async function jump(position) {
  assert.equal(
    await command({ type: "jump", position, source: "position" }),
    "accepted",
  );
  await ready();
}
async function settings() {
  if (!(await evaluate("!!document.querySelector('.glide-menu-panel')")))
    await click(".glide-menu-toggle");
  const p = await point(".glide-submenu-toggle");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p });
  await delay(80);
  if (!(await evaluate("!!document.querySelector('.glide-stepper-value')")))
    await click(".glide-submenu-toggle");
  await waitFor(
    "document.querySelector('.glide-stepper-value')",
    "slideshow settings",
  );
}
async function setDelay(value) {
  await settings();
  await click(".glide-stepper-value");
  await key("a", "KeyA", { modifiers: 2 });
  await send("Input.insertText", { text: value });
  await key("Enter");
  await waitFor(
    "document.querySelector('.glide-stepper-value')",
    "interval commit",
  );
}
async function dismissMenu() {
  if (await evaluate("!!document.querySelector('.glide-menu-panel')"))
    await click(".glide-menu-toggle");
}
async function record(extra = {}) {
  report.cases.push({ name: phase, ...(await state()), ...extra });
}
let preferenceKey;
let originalPreference;
try {
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1365,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await open();
  preferenceKey = await evaluate(
    "'glide-image-viewer:preferences:'+new URL(document.querySelector('base')?.getAttribute('href')??'/',location.origin).href",
  );
  originalPreference = await evaluate(
    `localStorage.getItem(${JSON.stringify(preferenceKey)})`,
  );
  phase = "defaults-and-real-settings";
  assert.deepEqual((await state()).slideshow, {
    playing: false,
    delay: 5,
    loop: false,
    random: false,
    paused: false,
  });
  await setDelay("1");
  await click('button[aria-label="Loop playback"]');
  await click('button[aria-label="Shuffle"]');
  assert.equal(
    await evaluate(
      'document.querySelector(\'button[aria-label="Shuffle"]\').getAttribute("aria-checked")',
    ),
    "true",
  );
  await screenshot("wide-settings");
  await record();

  phase = "explicit-toolbar-across-breakpoints";
  await click('button[aria-label="Show extended toolbar"]');
  assert.equal((await state()).extensionOpen, false);
  await dismissMenu();
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(250);
  assert.equal((await state()).extensionOpen, false);
  await settings();
  await click('button[aria-label="Show extended toolbar"]');
  assert.equal((await state()).extensionOpen, true);
  await screenshot("narrow-settings");
  await dismissMenu();
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1365,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(250);
  assert.equal((await state()).extensionOpen, true);
  await record();

  phase = "refresh-keeps-preferences-and-resets-session";
  await command({ type: "set-view-mode", mode: "fit-width", source: "menu" });
  await command({ type: "set-rotation", rotation: 90, source: "menu" });
  await delay(250);
  await command({ type: "toggle-zoom-lock", source: "button" });
  await click(playButton);
  assert.equal((await state()).slideshow.playing, true);
  await close();
  await open();
  const reopened = await state();
  assert.deepEqual(reopened.slideshow, {
    playing: false,
    delay: 1,
    loop: true,
    random: true,
    paused: false,
  });
  assert.equal(reopened.extensionOpen, true);
  assert.equal(reopened.view.mode, "fit-window");
  assert.equal(reopened.view.rotation, 0);
  assert.equal(reopened.view.locked, false);
  assert.equal(reopened.view.relativeZoom, 1);
  assert.deepEqual(reopened.view.offset, { x: 0, y: 0 });
  await record();
  await close();

  phase = "random-round-and-sequential-manual-navigation";
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: "Math.random = () => 0;",
  });
  await open("native-");
  assert.equal((await state()).total, 3);
  await delay(1500);
  await evaluate(
    `window.__randomDraws=[];window.__lastRandomPosition=${session}.getSnapshot().position;window.__detachRandom=${session}.subscribe(()=>{const s=${session}.getSnapshot();if(s.slideshow.playing && s.position!==window.__lastRandomPosition){window.__randomDraws.push(s.position);window.__lastRandomPosition=s.position}})`,
  );
  await click(playButton);
  await waitFor("window.__randomDraws.length>=3", "random positions", 10000);
  assert.deepEqual(
    await evaluate("window.__randomDraws.slice(0,3)"),
    [3, 2, 1],
  );
  await click(playButton);
  await evaluate("window.__detachRandom()");
  await jump(2);
  await command({ type: "next", source: "button" });
  assert.equal((await state()).position, 3);
  await command({ type: "previous", source: "button" });
  assert.equal((await state()).position, 2);
  await record({ changedPositions: await evaluate("window.__randomDraws") });
  await close();

  phase = "single-field-corruption";
  await evaluate(
    `localStorage.setItem(${JSON.stringify(preferenceKey)},JSON.stringify({delay:"damaged",loop:true,random:true,extensionOpen:true}))`,
  );
  await open();
  assert.deepEqual((await state()).slideshow, {
    playing: false,
    delay: 5,
    loop: true,
    random: true,
    paused: false,
  });
  assert.equal((await state()).extensionOpen, true);
  await record();
  await close();

  phase = "repeated-close-clears-session-resources";
  for (let index = 0; index < 5; index++) {
    await open("native-");
    await click(playButton);
    await close();
    const cleanup = await evaluate(
      "({portals:document.querySelectorAll('.glide-image-viewer').length,players:document.querySelectorAll('video.glide-native-video').length,slideshow:window.__lastSlideshowSession.getSnapshot().slideshow,resources:window.__lastSlideshowSession.getSnapshot().media.resources})",
    );
    assert.equal(cleanup.portals, 0);
    assert.equal(cleanup.players, 0);
    assert.equal(cleanup.slideshow.playing, false);
    for (const field of [
      "thumbnailBytes",
      "thumbnailDecodedBytes",
      "originalBytes",
      "originalDecodedBytes",
      "pendingRequests",
      "pendingDecodes",
      "pendingThumbnailRequests",
      "pendingOriginalRequests",
      "queuedThumbnailRequests",
      "queuedOriginalRequests",
      "pendingOriginalDecodes",
      "cachedThumbnails",
      "retainedOriginals",
      "activeVideoPlayers",
    ])
      assert.equal(cleanup.resources[field], 0, field);
    report.cases.push({ name: phase, index, cleanup });
  }
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.phase = phase;
  report.error = error.stack;
  await screenshot("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  if (preferenceKey && originalPreference !== undefined) {
    await evaluate(
      `localStorage.${originalPreference === null ? "removeItem" : "setItem"}(${JSON.stringify(preferenceKey)}${originalPreference === null ? "" : `,${JSON.stringify(originalPreference)}`})`,
    )
      .then(async () => {
        const restored = await evaluate(
          `localStorage.getItem(${JSON.stringify(preferenceKey)})`,
        );
        assert.equal(restored, originalPreference);
        report.preferenceRestored = true;
      })
      .catch((error) => {
        report.passed = false;
        report.restoreError = String(error);
        process.exitCode = 1;
      });
  }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  await send("Page.close").catch(() => {});
  socket.close();
}
console.log(
  JSON.stringify({
    passed: report.passed,
    phase: report.phase,
    cases: report.cases.length,
    output,
  }),
);
