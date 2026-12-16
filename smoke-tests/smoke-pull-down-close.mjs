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
async function waitFor(expression, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(40);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
const command = (value) =>
  evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
const report = { browser: browser.Browser, cases: [], exceptions };
let phase = "startup";
async function record(name, data) {
  report.cases.push({ name, ...data });
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
}
async function state(old = false) {
  return evaluate(`(() => {
    const s=${old ? "window.__closingSession" : session}.getSnapshot();
    const styles={};
    for(const selector of ['.glide-main-canvas','.glide-viewer-backdrop','.glide-top-toolbar-wrapper','.glide-nav-left','.glide-nav-right','.glide-filmstrip']) {
      const n=document.querySelector(selector); if(!n)continue;
      const style=getComputedStyle(n),m=new DOMMatrixReadOnly(style.transform==='none'?undefined:style.transform);
      styles[selector]={x:m.m41,y:m.m42,scale:m.a,opacity:Number(style.opacity),hidden:n.hidden,display:style.display};
    }
    const media={...s.media,url:s.media.url?.slice(0,80),mainImages:s.media.mainImages.map(i=>({...i,url:i.url?.slice(0,80)})),thumbnails:s.media.thumbnails.map(i=>({...i,url:i.url?.slice(0,80)}))};
    return {status:s.status,image:s.image?.id,position:s.position,canvas:s.canvas,view:s.view,media,resources:s.resources,mainItems:s.mainSwipe.items.length,filmstripItems:s.filmstrip.items.length,informationOpen:s.informationOpen,styles,portal:!!document.querySelector('.glide-image-viewer'),overflow:document.body.style.overflow,history:history.state,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).map(a=>({target:a.effect.target.className,start:a.startTime,time:a.currentTime,pending:a.pending,easing:a.effect.getTiming().easing.startsWith('linear(')?'linear()':a.effect.getTiming().easing}))};
  })()`);
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
async function viewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await send("Page.bringToFront");
  await delay(160);
}
async function open(video = false) {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25${video ? "&q=native-" : ""}`,
  });
  const index = video ? 0 : 1;
  await waitFor(
    `document.querySelectorAll('.image-card .preview-button button').length>${index}`,
    "image list",
  );
  await evaluate(
    `window.__hostBefore={overflow:document.body.style.overflow,history:history.state};document.querySelectorAll('.image-card .preview-button button')[${index}].click()`,
  );
  await waitFor(
    `${session}?.getSnapshot().canvas && ${session}.getSnapshot().media.status==='ready'`,
    "loaded viewer",
  );
  await delay(220);
}
async function remember() {
  await evaluate(
    `window.__closingSession=${session};window.__closeDone=false;window.__closingSession.whenClosed().then(()=>window.__closeDone=true);true`,
  );
}
async function closed() {
  await waitFor(
    "window.__closeDone && !document.querySelector('.glide-image-viewer')",
    "complete viewer release",
  );
  const result = await state(true);
  assert.equal(result.status, "closed");
  assert.equal(result.mainItems, 0);
  assert.equal(result.filmstripItems, 0);
  assert.equal(result.animations.length, 0);
  for (const [key, value] of Object.entries(result.media.resources))
    assert.equal(value, typeof value === "boolean" ? false : 0, key);
  for (const [key, value] of Object.entries(result.resources))
    assert.equal(value, 0, key);
  const restored = await evaluate(
    "({sameOverflow:document.body.style.overflow===window.__hostBefore.overflow,sameHistory:JSON.stringify(history.state)===JSON.stringify(window.__hostBefore.history)})",
  );
  assert.deepEqual(restored, { sameOverflow: true, sameHistory: true });
  return { ...result, restored };
}
async function close() {
  await remember();
  await command({ type: "close", source: "button" });
  return closed();
}
async function touch(type, x = 195, y = 300) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints:
      type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y, id: 1 }],
  });
}
function near(actual, expected, label, tolerance = 0.002) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}
function shared(value, progress, height, reduced = false) {
  const main = value.styles[".glide-main-canvas"];
  near(main.y, height * progress, "main translation", 0.5);
  near(main.scale, reduced ? 1 : 1 - progress * 0.5, "main scale");
  for (const [selector, item] of Object.entries(value.styles)) {
    if (item.hidden || item.display === "none") continue;
    near(item.opacity, 1 - progress, `${selector} opacity`);
    if (selector === ".glide-top-toolbar-wrapper")
      near(item.y, -10 * progress, "toolbar");
    if (selector === ".glide-nav-left")
      near(item.x, -10 * progress, "left navigation");
    if (selector === ".glide-nav-right")
      near(item.x, 10 * progress, "right navigation");
    if (selector === ".glide-filmstrip")
      near(item.y, 10 * progress, "filmstrip");
  }
}
async function retracted() {
  await waitFor(
    "!document.querySelector('.glide-image-viewer').classList.contains('glide-close-motion')",
    "pull-down retraction",
  );
  assert.equal((await state()).status, "open");
}
try {
  await send("Runtime.enable");
  await send("Page.enable");
  const version = await fetch(`${host}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "query { version { version hash } }" }),
  });
  report.stash = (await version.json()).data.version;
  assert.equal(
    (
      await fetch(`${host}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "mutation { reloadPlugins }" }),
      }).then((r) => r.json())
    ).data.reloadPlugins,
    true,
  );
  await viewport(390, 844);
  phase = "native shared progress and committed release";
  await open();
  const before = await state();
  await touch("touchStart");
  await delay(150);
  await touch("touchMove", 195, 511);
  await delay(35);
  const dragging = await state();
  shared(dragging, 0.25, 844);
  assert.deepEqual(dragging.view, before.view);
  await screenshot("01-shared-quarter-progress");
  await remember();
  await delay(150);
  await touch("touchEnd");
  const committed = await state();
  assert.equal(committed.status, "closing");
  assert.equal(await command({ type: "next", source: "button" }), "ignored");
  assert.equal(committed.media.resources.pendingRequests, 0);
  assert.equal(committed.media.resources.retainedOriginals, 1);
  assert.ok(committed.mainItems > 0 && committed.filmstripItems > 0);
  assert.equal(committed.animations.length, 6);
  assert.ok(
    committed.animations.every((a) => a.easing === "linear()" && !a.pending),
  );
  assert.equal(new Set(committed.animations.map((a) => a.start)).size, 1);
  await record(phase, { before, dragging, committed, after: await closed() });

  phase = "short fast fling and clear reverse";
  await open();
  await touch("touchStart");
  await touch("touchMove", 195, 360);
  await touch("touchEnd");
  await retracted();
  const short = await state();
  await touch("touchStart");
  await delay(150);
  await touch("touchMove", 195, 480);
  await delay(30);
  await touch("touchMove", 195, 430);
  await delay(10);
  await touch("touchEnd");
  await retracted();
  const reverse = await state();
  await screenshot("02-retracted-open");
  await record(phase, { short, reverse, after: await close() });

  phase = "rebound takeover from current displayed pose";
  await open();
  await touch("touchStart");
  await delay(150);
  await touch("touchMove", 195, 384);
  await delay(130);
  await touch("touchEnd");
  await delay(35);
  const takeover = await evaluate(
    `(() => {const s=${session};const before=new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.glide-main-canvas')).transform).m42;const blocked=s.dispatch({type:'zoom-in',source:'button'});const down=s.handleInput({type:'pointerdown',pointerId:91,pointerType:'touch',x:0,y:100});const move=s.handleInput({type:'pointermove',pointerId:91,pointerType:'touch',x:0,y:120});return new Promise(resolve=>requestAnimationFrame(()=>{const after=new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.glide-main-canvas')).transform).m42;resolve({before,after,blocked,down,move})}));})()`,
  );
  assert.ok(takeover.before > 0 && takeover.before < 84);
  assert.equal(takeover.blocked, "ignored");
  near(takeover.after, takeover.before + 20, "takeover translation", 0.75);
  await delay(150);
  await evaluate(
    `${session}.handleInput({type:'pointerup',pointerId:91,pointerType:'touch',x:0,y:120})`,
  );
  await retracted();
  await record(phase, { takeover, after: await close() });

  phase = "pointer cancellation and reduced motion";
  await open();
  await touch("touchStart");
  await touch("touchMove", 195, 500);
  await touch("touchCancel");
  await retracted();
  const cancelled = await state();
  await close();
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await open();
  await touch("touchStart");
  await delay(150);
  await touch("touchMove", 195, 360);
  await delay(30);
  const reduced = await state();
  shared(reduced, 60 / 844, 844, true);
  await screenshot("03-reduced-translation");
  await remember();
  await touch("touchMove", 195, 420);
  const reducedClosed = await closed();
  await touch("touchEnd");
  await send("Emulation.setEmulatedMedia", { features: [] });
  await record(phase, { cancelled, reduced, after: reducedClosed });

  phase = "requestAnimationFrame fallback shares one progress";
  await open();
  await evaluate(
    "window.__originalAnimate=Element.prototype.animate;Element.prototype.animate=function(){throw new Error('Forced close fallback')};window.__closeSamples=[];window.__sampleClose=true;(function sample(){const main=document.querySelector('.glide-main-canvas'),back=document.querySelector('.glide-viewer-backdrop');if(main&&back){const m=new DOMMatrixReadOnly(getComputedStyle(main).transform);window.__closeSamples.push({at:performance.now(),p:m.m42/innerHeight,opacity:1-Number(getComputedStyle(back).opacity)});}if(window.__sampleClose)requestAnimationFrame(sample)})()",
  );
  await touch("touchStart");
  await delay(150);
  await touch("touchMove", 195, 511);
  await delay(130);
  await remember();
  await touch("touchEnd");
  const fallback = await closed();
  const samples = await evaluate(
    "window.__sampleClose=false;Element.prototype.animate=window.__originalAnimate;window.__closeSamples",
  );
  assert.ok(samples.filter((p) => p.p > 0.25 && p.p < 1).length > 3);
  for (const sample of samples)
    near(sample.p, sample.opacity, "fallback shared progress");
  await record(phase, { samples, after: fallback });

  phase = "desktop sidebar width and tall-image eligibility";
  await viewport(1440, 900);
  await open();
  const desktopBefore = await state();
  assert.ok(desktopBefore.informationOpen);
  assert.equal(desktopBefore.canvas.width, 1110);
  await touch("touchStart", 500, 250);
  await delay(150);
  await touch("touchMove", 500, 475);
  await delay(35);
  const desktopDrag = await state();
  shared(desktopDrag, 0.25, 900);
  await screenshot("04-desktop-sidebar-quarter-progress");
  await delay(130);
  await touch("touchEnd");
  await retracted();
  await command({ type: "actual-size", source: "button" });
  for (let index = 0; index < 5; index++)
    await command({ type: "zoom-in", source: "button" });
  await delay(650);
  const tallBefore = await state();
  assert.ok(
    tallBefore.media.dimensions.height * tallBefore.view.zoom >
      tallBefore.canvas.height,
  );
  const tallInputs = await evaluate(
    `(() => {const s=${session},result=[];for(const sign of [-1,1]){result.push(s.handleInput({type:'pointerdown',pointerId:72,pointerType:'touch',x:0,y:0}));result.push(s.handleInput({type:'pointermove',pointerId:72,pointerType:'touch',x:0,y:sign*10000}));result.push(s.handleInput({type:'pointermove',pointerId:72,pointerType:'touch',x:0,y:sign*12000}));result.push(s.handleInput({type:'pointerup',pointerId:72,pointerType:'touch',x:0,y:sign*12000}));}return result})()`,
  );
  await delay(650);
  const tallAfter = await state();
  assert.equal(tallAfter.status, "open");
  near(tallAfter.styles[".glide-main-canvas"].y, 0, "tall-image remains pan");
  await record(phase, {
    desktopBefore,
    desktopDrag,
    tallBefore,
    tallInputs,
    tallAfter,
    after: await close(),
  });

  phase = "repeated open and pull-down releases";
  await viewport(390, 844);
  const cycles = [];
  for (let index = 0; index < 10; index++) {
    await open();
    await touch("touchStart");
    await delay(130);
    await touch("touchMove", 195, 450);
    await delay(130);
    await remember();
    await touch("touchEnd");
    cycles.push(await closed());
  }
  await record(phase, { cycles });

  phase = "native video stops at close commitment";
  const videoId = process.env.STASH_VIDEO_ID;
  assert.ok(
    videoId,
    "STASH_VIDEO_ID must identify the independently scanned H.264 image",
  );
  await viewport(1440, 900);
  await open(true);
  const position = await evaluate(
    `${session}.getSnapshot().filmstrip.items.find(i=>i.imageId===${JSON.stringify(videoId)})?.position`,
  );
  assert.ok(
    position > 0,
    "Video fixture is absent from the current collection",
  );
  await command({ type: "jump", position, source: "position" });
  await waitFor(
    `${session}.getSnapshot().image?.id===${JSON.stringify(videoId)} && !${session}.getSnapshot().mainSwipe.active`,
    "video selection",
  );
  await command({ type: "play-video", source: "button" });
  await waitFor(
    "document.querySelector('.glide-native-video')?.currentTime>0.2",
    "native playback",
  );
  await evaluate(
    "window.__closingVideo=document.querySelector('.glide-native-video')",
  );
  const playing = await state();
  await screenshot("05-native-video-before-close");
  await remember();
  await command({ type: "close", source: "button" });
  const videoCommitted = await state();
  assert.equal(videoCommitted.status, "closing");
  assert.equal(videoCommitted.media.resources.activeVideoPlayers, 0);
  const player = await evaluate(
    "({connected:window.__closingVideo.isConnected,src:window.__closingVideo.getAttribute('src'),paused:window.__closingVideo.paused})",
  );
  assert.deepEqual(player, { connected: false, src: null, paused: true });
  await record(phase, {
    playing,
    committed: videoCommitted,
    player,
    after: await closed(),
  });
  assert.deepEqual(exceptions, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failedPhase = phase;
  report.error = String(error.stack ?? error);
  report.failureState = await state().catch(() => null);
  await screenshot("failure").catch(() => {});
} finally {
  await evaluate(
    `window.__sampleClose=false;if(window.__originalAnimate)Element.prototype.animate=window.__originalAnimate;${session}?.close('unmount')`,
  ).catch(() => {});
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  await send("Page.close").catch(() => {});
  socket.close();
}
console.log(
  JSON.stringify(
    {
      passed: report.passed,
      failedPhase: report.failedPhase,
      cases: report.cases.map((item) => item.name),
      error: report.error,
    },
    null,
    2,
  ),
);
if (!report.passed) process.exitCode = 1;
