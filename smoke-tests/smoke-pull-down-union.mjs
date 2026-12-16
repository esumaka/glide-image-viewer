import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
const videoId = process.env.STASH_VIDEO_ID;
assert.ok(videoId, "STASH_VIDEO_ID must identify the verified H.264 image.");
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
let sequence = 0;
const pending = new Map();
const exceptions = [];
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
const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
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
const command = (value) =>
  evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
const report = { browser: browser.Browser, cases: [], exceptions };
let phase = "startup";
async function record(data) {
  report.cases.push({ name: phase, ...data });
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
}
async function state(old = false) {
  return evaluate(`(() => {
    const s=${old ? "window.__closingSession" : session}.getSnapshot();
    const nodes=[...document.querySelectorAll('.glide-filmstrip-item')].map(node=>({
      label:node.getAttribute('aria-label'),opacity:Number(getComputedStyle(node).opacity),
      width:node.getBoundingClientRect().width
    }));
    const main=document.querySelector('.glide-main-canvas');
    const transform=main?new DOMMatrixReadOnly(getComputedStyle(main).transform):null;
    return {status:s.status,position:s.position,image:s.image?.id,view:s.view,
      originalsPaused:s.media.originalsPaused,media:s.media.resources,resources:s.resources,
      informationOpen:s.informationOpen,mainItems:s.mainSwipe.items.length,
      filmstripItems:s.filmstrip.items.length,filmstripVisible:s.filmstrip.visible,
      filmstripHidden:document.querySelector('.glide-filmstrip')?.hidden,nodes,
      main:transform?{y:transform.m42,scale:transform.a}:null,
      backdropOpacity:document.querySelector('.glide-viewer-backdrop')?Number(getComputedStyle(document.querySelector('.glide-viewer-backdrop')).opacity):null,
      animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).map(a=>({
        target:a.effect.target.className,pending:a.pending,easing:a.effect.getTiming().easing.startsWith('linear(')?'linear()':a.effect.getTiming().easing
      }))};
  })()`);
}
async function screenshot(name) {
  const image = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(image.data, "base64"));
}
async function open(video = false) {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25${video ? "&q=native-" : ""}`,
  });
  await waitFor(
    "document.querySelectorAll('.image-card .preview-button button').length>1",
    "image list",
  );
  await evaluate(
    "window.__hostBefore={overflow:document.body.style.overflow,history:history.state};document.querySelectorAll('.image-card .preview-button button')[1].click()",
  );
  await waitFor(
    `${session}?.getSnapshot().canvas && ${session}.getSnapshot().media.status==='ready'`,
    "loaded viewer",
  );
  await delay(400);
}
async function remember() {
  await evaluate(
    `window.__closingSession=${session};window.__closeDone=false;window.__closingSession.whenClosed().then(()=>window.__closeDone=true);true`,
  );
}
async function closed() {
  await waitFor(
    "window.__closeDone && !document.querySelector('.glide-image-viewer')",
    "complete close",
  );
  const after = await state(true);
  assert.equal(after.status, "closed");
  assert.equal(after.mainItems, 0);
  assert.equal(after.filmstripItems, 0);
  assert.equal(after.animations.length, 0);
  for (const [key, value] of Object.entries(after.media))
    assert.equal(value, typeof value === "boolean" ? false : 0, key);
  for (const [key, value] of Object.entries(after.resources))
    assert.equal(value, 0, key);
  const restored = await evaluate(
    "({overflow:document.body.style.overflow===window.__hostBefore.overflow,history:JSON.stringify(history.state)===JSON.stringify(window.__hostBefore.history)})",
  );
  assert.deepEqual(restored, { overflow: true, history: true });
  return { ...after, restored };
}
async function touch(type, x, y) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints: type === "touchEnd" ? [] : [{ id: 1, x, y }],
  });
}
async function filmstripY() {
  return evaluate(
    "(() => {const r=document.querySelector('.glide-filmstrip').getBoundingClientRect();return r.y+r.height/2})()",
  );
}
async function rejectResiduals(close = false) {
  const result = await evaluate(`(() => {
    const s=window.__closingSession;
    const closeResult=${close ? "s.dispatch({type:'close',source:'button'})" : "null"};
    const before=s.getSnapshot();
    const pointer={pointerId:991,pointerType:'touch',x:10,y:10};
    const results=[s.handleFilmstripInput({type:'pointerdown',...pointer}),
      s.handleFilmstripInput({type:'pointermove',...pointer,x:300}),
      s.handleFilmstripInput({type:'pointerup',...pointer,x:300}),
      s.handleFilmstripInput({type:'wheel',deltaX:80,deltaY:0,deltaMode:0}),
      s.handleInput({type:'pointerdown',...pointer}),
      s.handleInformationInput({type:'pointerdown',...pointer}),
      s.dispatch({type:'zoom-in',source:'button'}),s.dispatch({type:'play-video',source:'button'})];
    return {closeResult,status:before.status,position:before.position,
      after:s.getSnapshot().position,results,media:s.getSnapshot().media.resources};
  })()`);
  assert.equal(result.status, "closing");
  assert.equal(result.after, result.position);
  assert.ok(result.results.every((value) => value === "ignored"));
  assert.equal(result.media.activeVideoPlayers, 0);
  return result;
}
function uniformOpacity(value) {
  assert.ok(value.nodes.length > 1);
  for (const node of value.nodes)
    assert.ok(Math.abs(node.opacity - 0.65) < 0.002, JSON.stringify(node));
}
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  const graphql = async (query) => {
    const response = await fetch(`${host}/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    const result = await response.json();
    assert.equal(result.errors, undefined);
    return result.data;
  };
  report.stash = (await graphql("query { version { version hash } }")).version;
  report.video = (
    await graphql(
      `query { findImage(id:${JSON.stringify(videoId)}) { id galleries { id } } }`,
    )
  ).findImage;
  assert.equal(report.video.id, videoId);
  assert.equal(
    (await graphql("mutation { reloadPlugins }")).reloadPlugins,
    true,
  );

  phase = "close during filmstrip dragging rejects remaining touch input";
  await open();
  let y = await filmstripY();
  await touch("touchStart", 300, y);
  await delay(60);
  await touch("touchMove", 230, y);
  await delay(400);
  const dragging = await state();
  uniformOpacity(dragging);
  assert.equal(dragging.originalsPaused, true);
  const mainBlocked = await evaluate(
    `${session}.handleInput({type:'pointerdown',pointerId:88,pointerType:'touch',x:100,y:100})`,
  );
  assert.equal(mainBlocked, "ignored");
  await screenshot("01-dragging-uniform-opacity");
  await remember();
  const dragCommit = await rejectResiduals(true);
  await touch("touchEnd");
  await record({
    dragging,
    mainBlocked,
    committed: dragCommit,
    after: await closed(),
  });

  phase = "close cancels released native filmstrip inertia and originals timer";
  await open();
  y = await filmstripY();
  await touch("touchStart", 330, y);
  await delay(50);
  await touch("touchMove", 280, y);
  await delay(400);
  await touch("touchMove", 190, y);
  await delay(30);
  await touch("touchMove", 100, y);
  await touch("touchEnd");
  const inertia = await state();
  uniformOpacity(inertia);
  assert.equal(inertia.originalsPaused, true);
  assert.ok(
    inertia.animations.some(
      (item) =>
        item.target === "glide-filmstrip-item" && item.easing === "linear()",
    ),
    "A native filmstrip inertia group must be running before close.",
  );
  await remember();
  await record({
    inertia,
    committed: await rejectResiduals(true),
    after: await closed(),
  });

  phase =
    "pull-down owns input ahead of filmstrip and drawer then rejects stale events";
  await open();
  await touch("touchStart", 195, 220);
  await delay(80);
  await touch("touchMove", 195, 380);
  await delay(80);
  const pulling = await state();
  assert.ok(Math.abs(pulling.main.y - 160) < 0.5);
  const blocked = await evaluate(
    `(() => {const s=${session};const p={type:'pointerdown',pointerId:89,pointerType:'touch',x:20,y:20};return [s.handleFilmstripInput(p),s.handleInformationInput(p),s.dispatch({type:'toggle-information',source:'button'})]})()`,
  );
  assert.deepEqual(blocked, ["ignored", "ignored", "ignored"]);
  await remember();
  await touch("touchEnd");
  await record({
    pulling,
    blocked,
    committed: await rejectResiduals(),
    after: await closed(),
  });

  phase =
    "an open drawer keeps filmstrip hidden while main-image pull-down closes";
  await open();
  assert.equal(
    await command({ type: "toggle-information", source: "button" }),
    "accepted",
  );
  await delay(500);
  const drawer = await state();
  assert.equal(drawer.informationOpen, true);
  assert.equal(drawer.filmstripHidden, true);
  await screenshot("02-open-drawer");
  await touch("touchStart", 195, 180);
  await delay(80);
  await touch("touchMove", 195, 340);
  await delay(80);
  const drawerPull = await state();
  assert.ok(Math.abs(drawerPull.main.y - 160) < 0.5);
  await remember();
  await touch("touchEnd");
  await record({
    drawer,
    pulling: drawerPull,
    committed: await rejectResiduals(),
    after: await closed(),
  });

  phase =
    "native video reserves canvas and stops immediately when filmstrip-held close commits";
  await open(true);
  const position = await evaluate(
    `${session}.getSnapshot().filmstrip.items.find(i=>i.imageId===${JSON.stringify(videoId)})?.position`,
  );
  assert.ok(position > 0, "The verified video must be in this browsing set.");
  await command({ type: "jump", position, source: "position" });
  await waitFor(
    `${session}.getSnapshot().image?.id===${JSON.stringify(videoId)}`,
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
  const videoBlocked = await evaluate(
    `${session}.handleInput({type:'pointerdown',pointerId:90,pointerType:'touch',x:100,y:100})`,
  );
  assert.equal(videoBlocked, "ignored");
  y = await filmstripY();
  await touch("touchStart", 195, y);
  await touch("touchMove", 191, y);
  const playing = await state();
  assert.equal(playing.media.activeVideoPlayers, 1);
  await screenshot("03-video-with-filmstrip-held");
  await remember();
  const videoCommit = await rejectResiduals(true);
  const player = await evaluate(
    "({connected:window.__closingVideo.isConnected,src:window.__closingVideo.getAttribute('src'),paused:window.__closingVideo.paused})",
  );
  assert.deepEqual(player, { connected: false, src: null, paused: true });
  await touch("touchEnd");
  await record({
    playing,
    videoBlocked,
    committed: videoCommit,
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
  await evaluate(`${session}?.close('unmount')`).catch(() => {});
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
