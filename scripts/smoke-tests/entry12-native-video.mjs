import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9992";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9237";
const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/17-live-evidence";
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
const requests = [];
const exceptions = [];
const mutations = [];
let intercept = null;
const held = new Set();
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
    const request = message.params.request;
    requests.push({
      url: request.url,
      method: request.method,
      type: message.params.type,
      at: Date.now(),
    });
    if (request.postData) {
      try {
        const operation = JSON.parse(request.postData);
        if (/^\s*mutation\b/.test(operation.query ?? ""))
          mutations.push(operation);
      } catch {
        /* Ignore non-GraphQL requests. */
      }
    }
  } else if (message.method === "Fetch.requestPaused") {
    const request = message.params;
    if (intercept === "hold") held.add(request.requestId);
    else if (intercept === "503")
      void send("Fetch.fulfillRequest", {
        requestId: request.requestId,
        responseCode: 503,
        body: "",
        responseHeaders: [{ name: "Content-Type", value: "text/plain" }],
      });
    else void send("Fetch.continueRequest", { requestId: request.requestId });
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
async function waitFor(expression, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(100);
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
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
const report = {
  browser: browser.Browser,
  cases: [],
  requests,
  exceptions,
  mutations,
};
let phase = "startup";
async function state() {
  return evaluate(
    `(() => {const s=${session}.getSnapshot(),v=document.querySelector('.glide-native-video');const rect=n=>{if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {image:s.image?.id,position:s.position,total:s.totalCount,media:s.media,swipe:s.mainSwipe,view:s.view,canvas:rect(document.querySelector('.glide-main-canvas')),overlay:{rect:rect(document.querySelector('.glide-video-overlay')),visibility:getComputedStyle(document.querySelector('.glide-video-overlay')).visibility},feedback:{rect:rect(document.querySelector('.glide-media-feedback')),visibility:getComputedStyle(document.querySelector('.glide-media-feedback')).visibility,text:document.querySelector('.glide-media-feedback').textContent},video:v?{src:v.currentSrc,currentTime:v.currentTime,duration:v.duration,paused:v.paused,controls:v.controls,readyState:v.readyState,width:v.videoWidth,height:v.videoHeight,rect:rect(v),error:v.error?.code}:null,playButton:!!document.querySelector('.glide-video-play')};})()`,
  );
}
async function command(value) {
  return evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
}
async function click(selector) {
  const point = await evaluate(
    `(() => {const node=document.querySelector(${JSON.stringify(selector)});if(!node || node.disabled)throw new Error('Control unavailable');const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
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
async function open() {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25&q=native-`,
  });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "fixture list",
  );
  await evaluate(
    `window.__nativeEvents=[];for(const type of ['loadstart','progress','loadedmetadata','play','playing','pause','waiting','timeupdate','seeking','seeked','ended','error','emptied'])document.addEventListener(type,e=>{if(e.target instanceof HTMLVideoElement)window.__nativeEvents.push({type,at:performance.now(),time:e.target.currentTime,ready:e.target.readyState,error:e.target.error?.code,src:e.target.currentSrc})},true)`,
  );
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    `${session}?.getSnapshot().canvas && ${session}.getSnapshot().media.status==='ready'`,
    "viewer",
  );
}
async function select(id) {
  const position = await evaluate(
    `${session}.getSnapshot().filmstrip.items.find(i=>i.imageId===${JSON.stringify(id)})?.position`,
  );
  assert.ok(position > 0, `Fixture is absent: ${id}`);
  const result = await command({ type: "jump", position, source: "position" });
  assert.notEqual(result, "invalid");
  await waitFor(
    `${session}.getSnapshot().image?.id===${JSON.stringify(id)} && !${session}.getSnapshot().mainSwipe.active`,
    "fixture selection",
  );
}
async function close() {
  report.eventGroups ??= [];
  report.eventGroups.push(await evaluate("window.__nativeEvents??[]"));
  await evaluate(`window.__lastSession=${session}`);
  await command({ type: "close", source: "button" });
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer release",
  );
}
async function touch(type, x = 400, y = 300) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints:
      type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y, id: 1 }],
  });
}
async function block(mode) {
  intercept = mode;
  if (mode)
    await send("Fetch.enable", {
      patterns: [{ urlPattern: "*/image/*/image?*", requestStage: "Request" }],
    });
  else {
    for (const requestId of held) {
      try {
        await send("Fetch.failRequest", { requestId, errorReason: "Aborted" });
      } catch {
        /* Navigation may already cancel the held request. */
      }
    }
    held.clear();
    await send("Fetch.disable");
  }
}
async function verifyControls() {
  const input = (type, x, pointerId = 7) =>
    evaluate(
      `${session}.handleInput(${JSON.stringify({ type, pointerId, pointerType: "touch", x, y: 0 })})`,
    );
  const atRest = () =>
    waitFor(`!${session}.getSnapshot().mainSwipe.active`, "settled controls");
  phase = "uncommitted-return-and-drag-activation";
  await input("pointerdown", 100);
  await input("pointermove", 30);
  await delay(150);
  const following = await state();
  assert.ok(Math.abs(following.overlay.rect.x + 70) < 2);
  assert.equal(following.overlay.visibility, "visible");
  assert.equal(
    await evaluate(
      "document.querySelector('.glide-video-play').getBoundingClientRect().width",
    ),
    44,
  );
  await input("pointerup", 30);
  const returning = await state();
  assert.equal(returning.swipe.committed, false);
  assert.equal(returning.overlay.visibility, "visible");
  assert.equal(
    await command({ type: "play-video", source: "button" }),
    "ignored",
  );
  await screenshot("07-uncommitted-return");
  await atRest();
  assert.equal((await state()).image, "1549");
  assert.equal((await state()).video, null);
  report.cases.push({ name: phase, following, returning });

  phase = "fresh-enter-activation-after-drag";
  await evaluate("document.querySelector('.glide-video-play').focus()");
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await waitFor(
    "document.querySelector('video')?.currentTime>0.2",
    "keyboard video play",
  );
  report.cases.push({ name: phase, state: await state() });
  assert.equal(
    await command({ type: "stop-video", source: "slideshow" }),
    "accepted",
  );

  phase = "committed-controls-and-continuous-takeover";
  await input("pointerdown", 100);
  await input("pointermove", -300);
  await delay(110);
  await input("pointerup", -300);
  const committed = await state();
  assert.equal(committed.image, "1550");
  assert.equal(committed.overlay.visibility, "hidden");
  assert.equal(committed.feedback.visibility, "hidden");
  await input("pointerdown", 100, 8);
  await input("pointermove", 500, 8);
  await delay(30);
  const takeover = await state();
  assert.equal(takeover.overlay.visibility, "hidden");
  await input("pointerup", 500, 8);
  await atRest();
  const settled = await state();
  assert.equal(settled.image, "1549");
  assert.equal(settled.overlay.visibility, "visible");
  assert.equal(settled.playButton, true);
  await screenshot("08-takeover-settled");
  report.cases.push({ name: phase, committed, takeover, settled });

  phase = "retry-controls-follow-the-same-track";
  await send("Network.clearBrowserCache");
  await block("503");
  await click(".glide-video-play");
  await waitFor(
    `${session}.getSnapshot().media.video.status==='failed'`,
    "retry control",
  );
  await block(null);
  await evaluate(
    "void(window.__retryNode=document.querySelector('.glide-media-feedback button'))",
  );
  await input("pointerdown", 100);
  await input("pointermove", 30);
  await delay(150);
  const retryFollowing = await state();
  assert.ok(Math.abs(retryFollowing.feedback.rect.x + 54) < 2);
  assert.equal(retryFollowing.feedback.visibility, "visible");
  assert.equal(
    await evaluate(
      "window.__retryNode===document.querySelector('.glide-media-feedback button')",
    ),
    true,
  );
  await screenshot("09-retry-following");
  await input("pointerup", 30);
  await atRest();
  assert.equal(
    await command({ type: "play-video", source: "button" }),
    "ignored",
  );
  assert.equal((await state()).video, null);
  report.cases.push({ name: phase, state: retryFollowing });

  phase = "fresh-space-retry-after-drag";
  await evaluate(
    "document.querySelector('.glide-media-feedback button').focus()",
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: " ",
    code: "Space",
    windowsVirtualKeyCode: 32,
    text: " ",
    unmodifiedText: " ",
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: " ",
    code: "Space",
    windowsVirtualKeyCode: 32,
  });
  await waitFor(
    "document.querySelector('video')?.currentTime>0.2",
    "keyboard video retry",
  );
  report.cases.push({ name: phase, state: await state() });

  phase = "wide-panel-canvas-centering";
  await select("1550");
  await select("1549");
  if (!(await evaluate(`${session}.getSnapshot().informationOpen`)))
    await click(".glide-information-toggle");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  if (!(await evaluate(`${session}.getSnapshot().informationOpen`)))
    await command({ type: "toggle-information", source: "button" });
  await delay(350);
  const wide = await state();
  assert.equal(wide.canvas.x, 330);
  assert.equal(wide.canvas.width, 950);
  const center = await evaluate(
    "(()=>{const r=document.querySelector('.glide-video-play').getBoundingClientRect();return r.x+r.width/2})()",
  );
  assert.ok(Math.abs(center - 805) < 1);
  await screenshot("10-wide-idle");
  report.cases.push({ name: phase, state: wide, center });
  await close();
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  report.passed = true;
}
try {
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.enable");
  await send("Page.bringToFront");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1000,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  phase = "idle";
  await open();
  await select("1549");
  await delay(600);
  assert.equal(
    requests.filter((r) => /\/image\/15(?:48|49|50)\/image\?/.test(r.url))
      .length,
    0,
  );
  assert.equal((await state()).playButton, true);
  await screenshot("01-idle");
  report.cases.push({ name: phase, state: await state() });
  if (process.env.STASH_SMOKE_FOCUS === "controls") {
    await verifyControls();
  } else {
    phase = "h264-play-pause-seek-resume";
    await click(".glide-video-play");
    await waitFor(
      "document.querySelector('video')?.currentTime>0.3",
      "H264 playback",
    );
    let s = await state();
    assert.equal(s.video.controls, true);
    assert.equal(s.video.width, 640);
    assert.equal(s.video.height, 360);
    assert.equal(s.media.resources.activeVideoPlayers, 1);
    assert.equal(s.media.resources.originalDecodedBytes, 0);
    await evaluate("document.querySelector('video').pause()");
    await waitFor(
      `${session}.getSnapshot().media.video.status==='paused'`,
      "native pause",
    );
    const paused = await state();
    await delay(800);
    assert.equal((await state()).video.currentTime, paused.video.currentTime);
    await evaluate("document.querySelector('video').currentTime=2");
    await waitFor(
      "document.querySelector('video').currentTime>=2",
      "native seek",
    );
    await evaluate("document.querySelector('video').play()");
    await waitFor(
      "document.querySelector('video').currentTime>2.3",
      "native resume",
    );
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 300,
      y: (await state()).video.rect.y + (await state()).video.rect.height - 30,
    });
    await delay(100);
    await screenshot("02-native-playing");
    assert.equal(
      await evaluate(
        "document.querySelector('video').getBoundingClientRect().bottom < document.querySelector('.glide-filmstrip').getBoundingClientRect().top",
      ),
      true,
      "Native controls must remain above the filmstrip",
    );
    report.cases.push({ name: phase, state: await state(), paused });

    phase = "native-region-and-remaining-navigation";
    const before = await state();
    await touch("touchStart", 400, 300);
    await touch("touchMove", 150, 300);
    await touch("touchEnd");
    await delay(200);
    assert.equal((await state()).position, before.position);
    assert.equal((await state()).swipe.active, false);
    await evaluate("document.querySelector('video').focus()");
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
    assert.equal((await state()).position, before.position);
    assert.equal(await command({ type: "next", source: "button" }), "accepted");
    assert.equal((await state()).video, null);
    assert.equal((await state()).media.resources.activeVideoPlayers, 0);
    await select("1549");
    await click(".glide-video-play");
    await waitFor(
      "document.querySelector('video')?.readyState>=2",
      "fresh replay",
    );
    assert.ok((await state()).video.currentTime < 2);
    report.cases.push({ name: phase, state: await state() });

    phase = "natural-end-and-restored-gestures";
    await evaluate(
      "document.querySelector('video').currentTime=document.querySelector('video').duration-0.3",
    );
    await waitFor(
      `${session}.getSnapshot().media.video.status==='idle'`,
      "natural end",
    );
    assert.equal((await state()).video, null);
    assert.equal((await state()).playButton, true);
    const gesturePoint = await evaluate(
      "(() => {const r=document.querySelector('.glide-main-canvas').getBoundingClientRect(),x=r.x+r.width*.75,y=r.y+r.height*.3,n=document.elementFromPoint(x,y);return {x,y,interactive:!!n?.closest('button,input,video,a'),hit:n?.className}})()",
    );
    assert.equal(gesturePoint.interactive, false);
    await touch("touchStart", gesturePoint.x, gesturePoint.y);
    await touch("touchMove", gesturePoint.x - 70, gesturePoint.y);
    await delay(100);
    s = await state();
    assert.equal(s.swipe.active, true);
    assert.equal(s.overlay.visibility, "visible");
    assert.ok(Math.abs(s.overlay.rect.x + 70) < 2);
    await screenshot("03-play-control-following");
    await touch("touchCancel");
    await waitFor(
      `!${session}.getSnapshot().mainSwipe.active`,
      "cancel return",
    );
    assert.equal((await state()).playButton, true);
    report.cases.push({ name: phase, drag: s, gesturePoint });

    phase = "vp9-opus";
    await select("1550");
    await click(".glide-video-play");
    await waitFor(
      "document.querySelector('video')?.currentTime>0.3",
      "VP9 playback",
    );
    s = await state();
    assert.equal(s.video.width, 480);
    assert.equal(s.video.height, 270);
    report.cases.push({ name: phase, state: s });
    await screenshot("04-vp9");

    phase = "unsupported-ffv1";
    await select("1548");
    await click(".glide-video-play");
    await waitFor(
      `${session}.getSnapshot().media.video.status==='unsupported'`,
      "unsupported codec",
    );
    s = await state();
    assert.equal(s.video, null);
    assert.equal(s.playButton, false);
    assert.equal(
      await evaluate(
        "!!document.querySelector('.glide-media-feedback button')",
      ),
      false,
    );
    await screenshot("05-unsupported");
    report.cases.push({ name: phase, state: s });

    phase = "recoverable-http-failure";
    await select("1549");
    await send("Network.clearBrowserCache");
    await block("503");
    await click(".glide-video-play");
    await waitFor(
      `${session}.getSnapshot().media.video.status==='failed' || ${session}.getSnapshot().media.video.status==='unsupported'`,
      "HTTP failure",
    );
    s = await state();
    report.cases.push({ name: phase, state: s });
    await screenshot("06-network-failure");
    assert.equal(s.media.video.status, "failed");
    await block(null);
    await click(".glide-media-feedback button");
    await waitFor(
      "document.querySelector('video')?.currentTime>0.2",
      "explicit retry",
    );

    phase = "real-thirty-second-stall";
    await select("1550");
    await send("Network.clearBrowserCache");
    await block("hold");
    const started = Date.now();
    await click(".glide-video-play");
    await waitFor(
      `${session}.getSnapshot().media.video.status==='failed'`,
      "thirty second timeout",
      35000,
    );
    const elapsed = Date.now() - started;
    s = await state();
    assert.ok(elapsed >= 30000);
    assert.equal(s.video, null);
    await delay(800);
    assert.equal((await state()).media.video.status, "failed");
    await block(null);
    report.cases.push({ name: phase, elapsed, state: s });

    phase = "twenty-native-cleanups";
    const cleanups = [];
    await close();
    for (let index = 0; index < 20; index++) {
      await open();
      await select("1549");
      await click(".glide-video-play");
      await waitFor(
        "document.querySelector('video')?.readyState>=2",
        "cleanup player",
      );
      await close();
      const result = await evaluate(
        "({players:document.querySelectorAll('.glide-native-video').length,portals:document.querySelectorAll('.glide-image-viewer').length,resources:window.__lastSession.getSnapshot().media.resources,history:history.state?.__glideImageViewer??null})",
      );
      assert.equal(result.players, 0);
      assert.equal(result.portals, 0);
      assert.equal(result.resources.activeVideoPlayers, 0);
      assert.equal(result.resources.thumbnailBytes, 0);
      assert.equal(result.resources.originalBytes, 0);
      cleanups.push(result);
    }
    report.cases.push({ name: phase, cleanups });
    assert.deepEqual(exceptions, []);
    assert.deepEqual(mutations, []);
    report.passed = true;
  }
} catch (error) {
  report.passed = false;
  report.failure = { phase, message: error.message, stack: error.stack };
  try {
    await screenshot("failure");
    report.failure.state = await state();
  } catch {
    /* The viewer may already be closed. */
  }
  process.exitCode = 1;
} finally {
  try {
    report.nativeEvents = await evaluate("window.__nativeEvents??[]");
  } catch {
    /* Keep prior failure evidence. */
  }
  try {
    await block(null);
  } catch {
    /* Target may be unavailable. */
  }
  await writeFile(
    `${output}/report.json`,
    JSON.stringify(
      report,
      (_key, value) =>
        typeof value === "string" && value.startsWith("data:")
          ? "[budgeted media URL]"
          : value,
      2,
    ),
  );
  try {
    await send("Target.closeTarget", { targetId: target.id });
  } catch {
    /* Browser cleanup owns the remaining target. */
  }
  socket.close();
}
console.log(
  JSON.stringify({
    passed: report.passed,
    cases: report.cases.map((c) => c.name),
    failure: report.failure?.phase,
    output,
  }),
);
