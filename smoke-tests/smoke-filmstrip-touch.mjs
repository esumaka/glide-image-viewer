import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { filmstripBounds } from "./filmstrip-bounds.mjs";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
await mkdir(output, { recursive: true });
const version = await (await fetch(`${cdp}/json/version`)).json();
const target = await (
  await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })
).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let sequence = 0;
const pending = new Map();
const exceptions = [];
const mutations = [];
const deferred = [];
let deferPages = false;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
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
      const request = JSON.parse(message.params.request.postData);
      if (/^\s*mutation\b/.test(request.query ?? ""))
        mutations.push(request.operationName ?? request.query);
    } catch {
      /* Ignore non-GraphQL requests. */
    }
  } else if (message.method === "Fetch.requestPaused") {
    if (deferPages && /findImages/.test(message.params.request.postData ?? ""))
      deferred.push(message.params.requestId);
    else
      void send("Fetch.continueRequest", {
        requestId: message.params.requestId,
      });
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(expression, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(40);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
async function command(value) {
  return evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
}
const pointerOrigins = new Map();
async function pointer(type, x, id = 1) {
  if (type === "pointerdown") {
    pointerOrigins.set(
      id,
      await evaluate(
        "(() => {const r=document.querySelector('.glide-filmstrip').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
      ),
    );
  }
  const origin = pointerOrigins.get(id);
  assert.ok(
    origin,
    "A pointer sequence must begin on the public filmstrip surface",
  );
  const result = await evaluate(
    `(() => {const event=new PointerEvent(${JSON.stringify(type)},${JSON.stringify({ bubbles: true, cancelable: true, pointerId: id, pointerType: "touch", isPrimary: true, clientX: origin.x + x, clientY: origin.y, button: 0, buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1 })});document.querySelector('.glide-filmstrip').dispatchEvent(event);return event.defaultPrevented})()`,
  );
  if (type !== "pointercancel")
    assert.equal(result, true, `${type} must reach the visible filmstrip`);
  if (type === "pointerup" || type === "pointercancel")
    pointerOrigins.delete(id);
  return result;
}
async function flick(id) {
  return evaluate(
    `(async()=>{const node=document.querySelector('.glide-filmstrip'),r=node.getBoundingClientRect();const input=(type,x)=>node.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:${id},pointerType:'touch',isPrimary:true,clientX:r.x+r.width/2+x,clientY:r.y+r.height/2,buttons:type==='pointerup'?0:1}));input('pointerdown',0);const started=performance.now();await new Promise(resolve=>setTimeout(resolve,50));input('pointermove',-100);input('pointerup',-100);return {position:${session}.getSnapshot().position,elapsed:performance.now()-started};})()`,
  );
}
async function snapshot() {
  return evaluate(
    `(() => { const s=${session}.getSnapshot(); const nav=document.querySelector('.glide-filmstrip'); const rect=nav.getBoundingClientRect(); return { position:s.position,total:s.totalCount,imageId:s.image?.id??null,paused:s.media.originalsPaused,resources:s.media.resources,visible:s.filmstrip.visible,center:s.filmstrip.center,height:s.filmstrip.height,lift:s.filmstrip.lift,nav:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},items:[...nav.querySelectorAll('button')].map(node=>{const r=(${filmstripBounds})(node);return {position:Number(node.getAttribute('aria-label').match(/\\d+/)?.[0]),selected:node.getAttribute('aria-current')==='true',x:r.x-rect.x,y:r.y-rect.y,width:r.width,height:r.height,opacity:Number(getComputedStyle(node).opacity),src:node.querySelector('img').src};}),animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-filmstrip')).length}; })()`,
  );
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
async function open(navigate = true) {
  if (navigate)
    await send("Page.navigate", {
      url: `${host}/images?disp=0&sortby=title&perPage=25`,
    });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "image list",
  );
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    `${session}?.getSnapshot().filmstrip.visible && ${session}.getSnapshot().media.status==='ready'`,
    "loaded viewer",
  );
  await delay(400);
}
async function close() {
  await evaluate(`window.__closingSession=${session}`);
  await command({ type: "close", source: "button" });
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer cleanup",
  );
}
async function settled() {
  await waitFor(
    `!document.getAnimations().some(a=>a.effect?.target?.closest?.('.glide-filmstrip'))`,
    "filmstrip animation settlement",
  );
  await delay(380);
}
async function touch(type, points = []) {
  await send("Input.dispatchTouchEvent", { type, touchPoints: points });
}
function near(value, expected, label, tolerance = 0.3) {
  assert.ok(
    Math.abs(value - expected) <= tolerance,
    `${label}: ${value} != ${expected}`,
  );
}
const report = { browser: version.Browser, cases: [], exceptions, mutations };
let phase = "startup";
try {
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.enable");
  await send("Page.bringToFront");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await open();
  await evaluate(
    "window.__touchEvents=[]; for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture']) window.addEventListener(type,event=>window.__touchEvents.push({type,pointerId:event.pointerId,x:event.clientX,primary:event.isPrimary,target:event.target.className}),true)",
  );
  phase = "trusted-wide-touch";
  await command({ type: "jump", position: 20, source: "position" });
  await settled();
  const initial = await snapshot();
  const x = initial.nav.x + initial.center,
    y = initial.nav.y + initial.nav.height / 2;
  await touch("touchStart", [{ x, y, id: 1 }]);
  await delay(100);
  await touch("touchMove", [{ x: x - 50, y, id: 1 }]);
  await delay(400);
  const followed = await snapshot();
  assert.equal(followed.position, 21);
  assert.equal(followed.paused, true);
  for (const item of followed.items) {
    near(item.width, 42, "narrow drag width");
    near(item.y, 8, "lowered drag position");
  }
  near(
    followed.items.find((item) => item.selected).x + 21,
    followed.center,
    "finger movement",
  );
  await screenshot("wide-following");
  await touch("touchStart", [
    { x: x - 50, y, id: 1 },
    { x: x + 50, y, id: 2 },
  ]);
  await touch("touchMove", [
    { x: x - 100, y, id: 1 },
    { x: x + 100, y, id: 2 },
  ]);
  await delay(50);
  assert.equal((await snapshot()).position, 22);
  await delay(130);
  await touch("touchEnd");
  await settled();
  const docked = await snapshot();
  near(
    docked.items.find((item) => item.selected).x +
      docked.items.find((item) => item.selected).width / 2,
    docked.center,
    "docked center",
  );
  await waitFor(
    `!${session}.getSnapshot().media.originalsPaused`,
    "original recovery",
  );
  await screenshot("wide-docked");
  report.cases.push({ name: phase, initial, followed, docked });

  phase = "native-inertia-takeover";
  const release = await flick(1);
  await delay(90);
  const drifting = await snapshot();
  assert.ok(drifting.animations > 0);
  assert.ok(drifting.position > release.position);
  await pointer("pointerdown", 0, 3);
  const held = await snapshot();
  await delay(300);
  const frozen = await snapshot();
  assert.equal(frozen.position, held.position);
  await pointer("pointermove", 50, 3);
  await delay(30);
  assert.equal((await snapshot()).position, held.position - 1);
  await pointer("pointercancel", 50, 3);
  await settled();
  assert.equal((await snapshot()).position, held.position - 1);
  report.cases.push({ name: phase, release, drifting, held, frozen });

  phase = "unloaded-data-and-real-endpoints";
  deferPages = true;
  await send("Fetch.enable", {
    patterns: [{ urlPattern: "*/graphql", requestStage: "Request" }],
  });
  await pointer("pointerdown", 0, 4);
  await delay(50);
  await pointer("pointermove", -16000, 4);
  await delay(380);
  const unknown = await snapshot();
  assert.equal(unknown.imageId, null);
  assert.ok(unknown.position > 300);
  assert.equal(unknown.paused, true);
  assert.ok(deferred.length > 0);
  const unknownItem = unknown.items.find((item) => item.selected);
  near(unknownItem.width, 42, "unknown width");
  assert.match(unknownItem.src, /^data:image\/svg\+xml/);
  await screenshot("unknown-position");
  deferPages = false;
  for (const requestId of deferred.splice(0))
    await send("Fetch.continueRequest", { requestId });
  await send("Fetch.disable");
  await waitFor(
    `${session}.getSnapshot().image !== null`,
    "late browsing data",
  );
  await delay(150);
  const arrived = await snapshot();
  assert.equal(arrived.position, unknown.position);
  near(
    arrived.items.find((item) => item.selected).width,
    42,
    "late data remains narrow",
  );
  await pointer("pointermove", -100000, 4);
  await delay(30);
  const last = await snapshot();
  assert.equal(last.position, last.total);
  await pointer("pointermove", -99950, 4);
  assert.equal((await snapshot()).position, last.total - 1);
  await pointer("pointermove", 100000, 4);
  assert.equal((await snapshot()).position, 1);
  await pointer("pointermove", 99950, 4);
  assert.equal((await snapshot()).position, 2);
  await delay(120);
  await pointer("pointerup", 99950, 4);
  await settled();
  await screenshot("endpoint-docked");
  assert.ok((await snapshot()).items.length <= 40);
  report.cases.push({ name: phase, unknown, arrived, last });

  phase = "raf-and-reduced-motion";
  await evaluate(
    "window.__savedAnimate=Element.prototype.animate; window.__savedSetKeyframes=KeyframeEffect.prototype.setKeyframes; Element.prototype.animate=function(...args){if(this.closest?.('.glide-filmstrip'))throw new Error('Forced external animation failure');return window.__savedAnimate.apply(this,args)}; KeyframeEffect.prototype.setKeyframes=function(...args){if(this.target?.closest?.('.glide-filmstrip'))throw new Error('Forced pooled animation failure');return window.__savedSetKeyframes.apply(this,args)}",
  );
  const fallbackRelease = await flick(5);
  await delay(80);
  const fallback = await snapshot();
  assert.equal(fallback.animations, 0);
  assert.ok(fallback.position > fallbackRelease.position);
  await pointer("pointerdown", 0, 6);
  const stopped = (await snapshot()).position;
  await delay(150);
  assert.equal((await snapshot()).position, stopped);
  await pointer("pointercancel", 0, 6);
  await delay(380);
  await evaluate(
    "Element.prototype.animate=window.__savedAnimate;delete window.__savedAnimate;KeyframeEffect.prototype.setKeyframes=window.__savedSetKeyframes;delete window.__savedSetKeyframes",
  );
  await evaluate(
    "void(window.__reducedMotionChanged=new Promise(resolve=>matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',resolve,{once:true})))",
  );
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await evaluate(
    "window.__reducedMotionChanged.then(()=>{delete window.__reducedMotionChanged;return true})",
  );
  await pointer("pointerdown", 0, 7);
  await delay(20);
  await pointer("pointermove", -100, 7);
  await pointer("pointerup", -100, 7);
  const reduced = await snapshot();
  assert.equal(reduced.animations, 0);
  await delay(200);
  assert.equal((await snapshot()).position, reduced.position);
  report.cases.push({ name: phase, fallback, reduced });
  await send("Emulation.setEmulatedMedia", { features: [] });

  phase = "narrow-layout-and-repeated-cleanup";
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // The shell's visibility transition lasts 280ms; wait for it as well as motion.
  await settled();
  const hidden = await snapshot();
  assert.equal(hidden.visible, false);
  assert.equal(hidden.animations, 0);
  const hiddenPosition = hidden.position;
  await evaluate(
    "document.querySelector('.glide-filmstrip').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:80,pointerType:'touch',clientX:0,clientY:0}))",
  );
  assert.equal((await snapshot()).position, hiddenPosition);
  await command({ type: "toggle-information", source: "button" });
  await waitFor(
    `${session}.getSnapshot().filmstrip.visible`,
    "visible narrow filmstrip",
  );
  await pointer("pointerdown", 0, 8);
  await delay(50);
  await pointer("pointermove", -81, 8);
  await delay(380);
  const narrow = await snapshot();
  assert.equal(narrow.visible, true);
  assert.ok(narrow.items.length > 0);
  for (const item of narrow.items)
    near(item.width, 34.5, "narrow viewport width");
  await screenshot("narrow-following");
  await pointer("pointerup", -81, 8);
  await settled();
  await screenshot("narrow-docked");
  await close();
  const cleanup = [];
  for (let round = 0; round < 10; round++) {
    await open(false);
    await pointer("pointerdown", 0, round + 20);
    await delay(20);
    await pointer("pointermove", -1000, round + 20);
    await pointer("pointerup", -1000, round + 20);
    await close();
    const released = await evaluate(
      "({viewers:document.querySelectorAll('.glide-image-viewer').length,items:document.querySelectorAll('.glide-filmstrip-item').length,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length,resources:window.__closingSession.getSnapshot().media.resources})",
    );
    assert.equal(released.viewers, 0);
    assert.equal(released.items, 0);
    assert.equal(released.animations, 0);
    for (const [key, value] of Object.entries(released.resources))
      if (typeof value === "number") assert.equal(value, 0, `released ${key}`);
    cleanup.push(released);
  }
  report.cases.push({ name: phase, hidden, narrow, cleanup });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.phase = phase;
  report.error = String(error.stack ?? error);
  try {
    await screenshot("failure");
  } catch {
    /* Preserve the initial failure. */
  }
  process.exitCode = 1;
} finally {
  try {
    report.touchEvents = await evaluate("window.__touchEvents ?? []");
  } catch {
    /* Preserve the initial failure. */
  }
  deferPages = false;
  for (const requestId of deferred.splice(0)) {
    try {
      await send("Fetch.continueRequest", { requestId });
    } catch {
      /* The tab may have closed. */
    }
  }
  try {
    await send("Fetch.disable");
    await evaluate(
      "if(window.__savedAnimate){Element.prototype.animate=window.__savedAnimate;delete window.__savedAnimate} if(window.__savedSetKeyframes){KeyframeEffect.prototype.setKeyframes=window.__savedSetKeyframes;delete window.__savedSetKeyframes}",
    );
  } catch {
    /* Cleanup remains recorded by the owner. */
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
    exceptions: exceptions.length,
    mutations: mutations.length,
  }),
);
