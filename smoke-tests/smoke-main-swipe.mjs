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
  const point = await evaluate(
    `(() => {const node=document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if(!node || node.disabled) throw new Error('Control is unavailable: '+${JSON.stringify(selector)}); const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
  );
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    button: "left",
    clickCount: 1,
    ...point,
  });
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
    ...point,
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
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
const report = { browser: browser.Browser, cases: [], exceptions, mutations };
let phase = "startup";
async function state() {
  return evaluate(`(() => {
    const s=${session}.getSnapshot();
    const rect=${filmstripBounds};
    const pages=[...document.querySelectorAll('.glide-main-page')];
    const film=[...document.querySelectorAll('.glide-filmstrip-item')];
    return {position:s.position,total:s.totalCount,imageId:s.image?.id,swipe:{...s.mainSwipe,items:s.mainSwipe.items.map(({coordinate,position,imageId,pose})=>({coordinate,position,imageId,pose:pose?{zoom:pose.zoom,rotation:pose.rotation,offset:pose.offset}:null}))},view:s.view,media:{status:s.media.status,original:s.media.original,resources:s.media.resources},canvas:rect(document.querySelector('.glide-main-canvas')),feedback:{rect:rect(document.querySelector('.glide-media-feedback')),visibility:getComputedStyle(document.querySelector('.glide-media-feedback')).visibility,text:document.querySelector('.glide-media-feedback').textContent},pages:pages.map(node=>({current:node.getAttribute('aria-hidden')==='false',rect:rect(node),transform:node.style.transform})),film:film.map(node=>({selected:node.getAttribute('aria-current')==='true',rect:rect(node),opacity:Number(getComputedStyle(node).opacity)})),animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).map(a=>({className:a.effect.target.className,time:a.currentTime,easing:a.effect.getTiming().easing}))};
  })()`);
}
async function command(value) {
  return evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
}
async function open(query = "", navigate = true) {
  if (navigate)
    await send("Page.navigate", {
      url: `${host}/images?disp=0&sortby=title&perPage=25${query ? `&q=${encodeURIComponent(query)}` : ""}`,
    });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "image list",
  );
  await click(".image-card .preview-button button");
  await waitFor(
    `Boolean(${session}?.getSnapshot().canvas) && ${session}.getSnapshot().media.status==='ready'`,
    "measured loaded viewer",
  );
  await delay(200);
}
async function close() {
  await evaluate(`window.__closingSession=${session}`);
  await command({ type: "close", source: "button" });
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer release",
  );
}
async function touch(type, x = 250, y = 300) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints:
      type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y, id: 1 }],
  });
}
async function drag(dx = -100) {
  await touch("touchStart");
  await delay(100);
  await touch("touchMove", 250 + dx);
  await delay(120);
}
async function stop() {
  await waitFor(
    `!${session}.getSnapshot().mainSwipe.active`,
    "swipe settlement",
  );
  await delay(30);
}
function near(a, b, label, tolerance = 0.2) {
  assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} != ${b}`);
}
async function trajectory(name) {
  return evaluate(
    `new Promise(resolve=>{const samples=[];const start=performance.now();const frame=()=>{const s=${session}.getSnapshot();const p=document.querySelector('.glide-main-page[aria-hidden="false"]');const f=document.querySelector('.glide-filmstrip-item[aria-current="true"]');const r=p?.getBoundingClientRect();const t=(${filmstripBounds})(f);samples.push({time:performance.now()-start,position:s.position,settling:s.mainSwipe.settling,page:r?{x:r.x,width:r.width}:null,film:t?{x:t.x,width:t.width,y:t.y}:null,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-main-page')).map(a=>a.effect.getTiming().easing)});if(performance.now()-start<700)requestAnimationFrame(frame);else resolve(samples);};requestAnimationFrame(frame);})`,
  ).then(async (samples) => {
    await writeFile(`${output}/${name}.json`, JSON.stringify(samples, null, 2));
    return samples;
  });
}
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Page.bringToFront");
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await viewport(390, 844);
  await open();
  phase = "native-shared-progress";
  const baseline = await state();
  await drag();
  const dragging = await state();
  assert.equal(dragging.position, baseline.position);
  const outgoing = dragging.pages.find((p) => p.current);
  near(outgoing.rect.x, -100, "Main image follows touch");
  near(
    dragging.feedback.rect.x,
    baseline.feedback.rect.x - 100,
    "Unscaled feedback follows track",
  );
  const first = dragging.film.find((i) => i.selected);
  assert.ok(
    first.rect.width <= baseline.film.find((i) => i.selected).rect.width,
  );
  assert.ok(first.rect.y > baseline.film.find((i) => i.selected).rect.y);
  assert.ok(first.opacity < 1);
  await screenshot("01-native-drag");
  const nativeTrace = trajectory("native-trajectory");
  await evaluate(
    `window.addEventListener('pointerup',()=>{window.__releaseClocks=document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-main-page,.glide-media-feedback,.glide-filmstrip')).map(a=>({pending:a.pending,startTime:a.startTime,currentTime:a.currentTime,className:a.effect.target.className}));},{once:true});`,
  );
  await touch("touchEnd");
  const releaseClocks = await evaluate("window.__releaseClocks");
  await writeFile(
    `${output}/release-clocks.json`,
    JSON.stringify(releaseClocks, null, 2),
  );
  assert.ok(releaseClocks.length > 0);
  assert.ok(
    releaseClocks.every(
      (clock) => !clock.pending && typeof clock.startTime === "number",
    ),
    "Shared native effects must begin on an explicit timeline, not pending at zero",
  );
  assert.ok(
    Math.max(...releaseClocks.map((clock) => clock.startTime)) -
      Math.min(...releaseClocks.map((clock) => clock.startTime)) <
      0.01,
    "Main image and filmstrip must share the native timeline origin",
  );
  const committed = await state();
  assert.equal(committed.position, baseline.position + 1);
  assert.equal(committed.feedback.visibility, "hidden");
  assert.ok(
    committed.animations.some((a) => String(a.easing).startsWith("linear(")),
  );
  assert.equal(await command({ type: "next", source: "keyboard" }), "ignored");
  await stop();
  const settled = await state();
  near(settled.pages.find((p) => p.current).rect.x, 0, "Settled page");
  near(
    settled.film.find((i) => i.selected).rect.x +
      settled.film.find((i) => i.selected).rect.width / 2,
    195,
    "Settled filmstrip",
  );
  assert.equal(settled.feedback.visibility, "visible");
  assert.equal(settled.pages.length, 1);
  const trace = await nativeTrace;
  assert.ok(trace.some((s) => s.settling && s.page.x > 1 && s.page.x < 290));
  await screenshot("02-native-settled");
  report.cases.push({
    name: phase,
    baseline,
    dragging,
    committed,
    settled,
    samples: trace.length,
  });

  phase = "continuous-native-takeover";
  await evaluate(
    `window.__swipeSamples=[];window.__swipeUnsubscribe=${session}.subscribe(()=>{const s=${session}.getSnapshot();window.__swipeSamples.push({position:s.position,active:s.mainSwipe.active,panels:s.mainSwipe.items.length});})`,
  );
  await drag();
  await touch("touchEnd");
  await delay(30);
  await drag();
  await touch("touchEnd");
  await delay(30);
  await drag(100);
  await touch("touchEnd");
  await stop();
  const continuous = await state();
  assert.equal(continuous.position, baseline.position + 2);
  const commits = await evaluate(
    "window.__swipeUnsubscribe();window.__swipeSamples",
  );
  assert.ok(commits.every((s) => s.panels <= 5));
  report.cases.push({ name: phase, continuous, commits });

  phase = "forced-raf";
  await evaluate(
    `window.__originalAnimate=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.closest('.glide-main-page,.glide-media-feedback,.glide-filmstrip'))throw new Error('Forced rAF boundary');return window.__originalAnimate.apply(this,args);}`,
  );
  await drag();
  const fallbackTrace = trajectory("fallback-trajectory");
  await touch("touchEnd");
  await stop();
  const fallback = await state();
  const raf = await fallbackTrace;
  assert.ok(raf.some((s) => s.settling && s.page.x > 1 && s.page.x < 290));
  assert.ok(raf.every((s) => s.animations.length === 0));
  await screenshot("03-fallback-settled");
  report.cases.push({ name: phase, fallback, samples: raf.length });
  await evaluate("Element.prototype.animate=window.__originalAnimate");

  phase = "rapid-finite-window-takeover";
  const windowRuns = [];
  for (const mode of ["native", "raf"]) {
    if (mode === "raf")
      await evaluate(
        `window.__originalAnimate=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.closest('.glide-main-page,.glide-media-feedback,.glide-filmstrip'))throw new Error('Forced rAF boundary');return window.__originalAnimate.apply(this,args);}`,
      );
    const frames = await evaluate(`(async()=>{
      const session=${session};
      for(let gesture=0;gesture<40;gesture++) {
        session.handleInput({type:'pointerdown',pointerType:'touch',pointerId:14,x:100,y:0});
        session.handleInput({type:'pointermove',pointerType:'touch',pointerId:14,x:0,y:0});
        session.handleInput({type:'pointerup',pointerType:'touch',pointerId:14,x:0,y:0});
      }
      const frames=[]; const start=performance.now();
      while(performance.now()-start<700) {
        await new Promise(requestAnimationFrame);
        const s=session.getSnapshot(); const canvas=document.querySelector('.glide-main-canvas').getBoundingClientRect();
        const pages=[...document.querySelectorAll('.glide-main-page')].map(n=>n.getBoundingClientRect()).filter(r=>r.right>canvas.left&&r.left<canvas.right).sort((a,b)=>a.left-b.left);
        frames.push({position:s.position,coordinate:s.mainSwipe.coordinate,active:s.mainSwipe.active,mounted:document.querySelectorAll('.glide-main-page').length,covered:pages.length>0&&pages[0].left<=canvas.left+0.5&&pages.at(-1).right>=canvas.right-0.5&&pages.every((r,i)=>i===0||Math.abs(r.left-pages[i-1].right)<0.5),filmstrip:document.querySelectorAll('.glide-filmstrip-item').length});
      }
      return frames;
    })()`);
    assert.ok(
      frames.every((f) => f.covered),
      "The displayed track must stay covered while its finite window advances",
    );
    assert.ok(frames.every((f) => f.mounted <= 5));
    assert.ok(frames.every((f) => f.filmstrip <= 24));
    assert.equal(frames.at(-1).active, false);
    await writeFile(
      `${output}/${mode}-rapid-window.json`,
      JSON.stringify(frames, null, 2),
    );
    windowRuns.push({ mode, frames });
    if (mode === "raf")
      await evaluate("Element.prototype.animate=window.__originalAnimate");
  }
  report.cases.push({ name: phase, windowRuns });

  phase = "two-image-endpoints";
  await close();
  await open("1 MonVert Nature Walk");
  const two = await state();
  assert.equal(two.total, 2);
  await drag(100);
  const beforeWrap = await state();
  near(
    beforeWrap.film.find((i) => i.selected).rect.x,
    two.film.find((i) => i.selected).rect.x,
    "No endpoint sweep",
  );
  await touch("touchEnd");
  await stop();
  const afterWrap = await state();
  assert.equal(afterWrap.position, 2);
  assert.equal(afterWrap.film.length, 2);
  near(
    afterWrap.film.find((i) => i.selected).rect.x +
      afterWrap.film.find((i) => i.selected).rect.width / 2,
    195,
    "Two-image wrapped center",
  );
  await screenshot("04-two-image-wrap");
  report.cases.push({ name: phase, two, beforeWrap, afterWrap });

  phase = "reduced-motion-and-interruption";
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await drag(100);
  const reducedDrag = await state();
  near(
    reducedDrag.pages.find((p) => p.current).rect.x,
    100,
    "Reduced motion keeps following",
  );
  await touch("touchEnd");
  const reduced = await state();
  assert.equal(reduced.swipe.active, false);
  assert.equal(reduced.position, 1);
  await send("Emulation.setEmulatedMedia", { features: [] });
  await drag();
  await touch("touchCancel");
  const canceled = await state();
  assert.equal(canceled.swipe.active, false);
  assert.equal(canceled.position, 1);
  report.cases.push({ name: phase, reducedDrag, reduced, canceled });

  phase = "unscaled-retry-controls";
  await close();
  await send("Network.setBlockedURLs", { urls: ["*/image/*/image*"] });
  await open();
  await waitFor(
    "document.querySelector('.glide-retry-message')",
    "real failed-original retry control",
  );
  await command({ type: "set-rotation", rotation: 90, source: "menu" });
  await delay(220);
  const retryBefore = await state();
  await drag();
  const retryDrag = await state();
  near(
    retryDrag.feedback.rect.x,
    retryBefore.feedback.rect.x - 100,
    "Retry follows page",
  );
  near(
    retryDrag.feedback.rect.width,
    retryBefore.feedback.rect.width,
    "Retry is not image-scaled",
  );
  near(
    retryDrag.feedback.rect.height,
    retryBefore.feedback.rect.height,
    "Retry is not image-rotated",
  );
  assert.ok(retryDrag.feedback.text.length > 0);
  await screenshot("05-retry-follows-page");
  await touch("touchEnd");
  const retryCommitted = await state();
  assert.equal(retryCommitted.feedback.visibility, "hidden");
  await stop();
  const retrySettled = await state();
  assert.equal(retrySettled.feedback.visibility, "visible");
  await send("Network.setBlockedURLs", { urls: [] });
  await click(".glide-retry-message");
  await waitFor(
    `!document.querySelector('.glide-retry-message') && ${session}.getSnapshot().media.original.status==='ready'`,
    "original retry recovery",
  );
  report.cases.push({
    name: phase,
    retryBefore,
    retryDrag,
    retryCommitted,
    retrySettled,
  });
  await close();
  await open();

  phase = "wide-canvas-touch";
  await viewport(1440, 900);
  await command({ type: "toggle-information", source: "button" });
  await waitFor(
    `${session}.getSnapshot().canvas.width===1110`,
    "wide canvas beside information",
  );
  const wideBefore = await state();
  await touch("touchStart", 700, 300);
  await delay(100);
  await touch("touchMove", 400, 300);
  await delay(120);
  const wideDrag = await state();
  near(
    wideDrag.pages.find((p) => p.current).rect.x,
    wideBefore.canvas.x - 300,
    "Wide canvas follows touch",
  );
  await screenshot("06-wide-drag");
  await touch("touchEnd");
  await stop();
  const wideSettled = await state();
  assert.equal(wideSettled.position, wideBefore.position + 1);
  near(
    wideSettled.film.find((i) => i.selected).rect.x +
      wideSettled.film.find((i) => i.selected).rect.width / 2,
    wideSettled.canvas.x + wideSettled.canvas.width / 2,
    "Wide filmstrip follows canvas center",
  );
  assert.equal(wideSettled.film.find((i) => i.selected).rect.height, 56);
  report.cases.push({ name: phase, wideBefore, wideDrag, wideSettled });
  await viewport(390, 844);
  await command({ type: "toggle-information", source: "button" });

  phase = "close-recovery";
  const cycles = [];
  const resourceSnapshots = [];
  for (let i = 0; i < 10; i++) {
    await drag();
    await touch("touchEnd");
    await close();
    const released = await evaluate(
      "({portals:document.querySelectorAll('.glide-image-viewer').length,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length,marker:!!history.state?.__glideImageViewer})",
    );
    assert.deepEqual(released, { portals: 0, animations: 0, marker: false });
    cycles.push(released);
    const releasedMedia = await evaluate(
      "window.__closingSession.getSnapshot().media.resources",
    );
    assert.ok(
      Object.values(releasedMedia).every(
        (value) => value === 0 || value === false,
      ),
    );
    resourceSnapshots.push(releasedMedia);
    await open("", false);
  }
  await close();
  report.cases.push({ name: phase, cycles, resourceSnapshots });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failedPhase = phase;
  report.error = String(error.stack ?? error);
  try {
    report.failure = await state();
    await screenshot("failure");
  } catch {}
  process.exitCode = 1;
} finally {
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  await send("Page.close").catch(() => {});
  socket.close();
}
