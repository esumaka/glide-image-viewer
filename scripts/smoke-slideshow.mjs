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
    `(() => {const s=${session}.getSnapshot();return {status:s.status,position:s.position,total:s.totalCount,image:s.image?.id,slideshow:s.slideshow,display:s.media.display,video:s.media.video.status,resources:s.media.resources,hidden:document.hidden}})()`,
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
  const initial = await state();
  assert.deepEqual(initial.slideshow, {
    playing: false,
    delay: 5,
    loop: false,
    random: false,
    paused: false,
  });

  if (process.env.STASH_SMOKE_FOCUS === "layout") {
    for (const width of [1365, 390]) {
      phase = `menu-over-active-feedback-${width}`;
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: width === 390 ? 844 : 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await jump((await state()).total);
      await command({ type: "next", source: "button" });
      await settings();
      const feedback = await evaluate(
        "(() => {const n=document.querySelector('.glide-action-indicator.active'),r=n?.getBoundingClientRect();return {active:!!n,text:n?.textContent,rect:r?{x:r.x,y:r.y,width:r.width,height:r.height}:null}})()",
      );
      assert.equal(feedback.active, true);
      await screenshot(`feedback-menu-${width}`);
      await record({ feedback });
      await dismissMenu();
    }
    await close();
  } else {
    phase = "interval-editing-and-layout";
    await setDelay("99");
    assert.equal((await state()).slideshow.delay, 60);
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.glide-stepper-button')[1].disabled",
      ),
      true,
    );
    await setDelay("0");
    assert.equal((await state()).slideshow.delay, 1);
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-stepper-button').disabled",
      ),
      true,
    );
    await click(".glide-stepper-value");
    await key("a", "KeyA", { modifiers: 2 });
    await key("Backspace");
    await key(" ", "Space");
    assert.equal((await state()).slideshow.playing, false);
    await key("Enter");
    assert.equal((await state()).slideshow.delay, 1);
    await screenshot("wide-settings");
    await dismissMenu();
    await record();

    phase = "sequential-play-and-space";
    await click(playButton);
    await waitFor(
      `${session}.getSnapshot().position>=${initial.position + 2}`,
      "two sequential advances",
      7000,
    );
    assert.equal((await state()).slideshow.playing, true);
    await evaluate("document.activeElement?.blur()");
    await key(" ", "Space");
    assert.equal((await state()).slideshow.playing, false);
    await record();

    phase = "manual-next-full-interval";
    await jump(1);
    await command({ type: "set-slideshow-delay", value: "2", source: "menu" });
    await click(playButton);
    await delay(1100);
    await click(".glide-nav-right");
    await waitFor(
      `${session}.getSnapshot().position===2 && !${session}.getSnapshot().mainSwipe.active`,
      "manual next",
    );
    await ready();
    await delay(1200);
    assert.equal((await state()).position, 2);
    await waitFor(
      `${session}.getSnapshot().position===3`,
      "new full interval",
      2500,
    );
    await record();

    phase = "jump-filmstrip-wheel-stop";
    await jump(5);
    assert.equal((await state()).slideshow.playing, false);
    await click(playButton);
    const selected = await evaluate(
      "Array.from(document.querySelectorAll('.glide-filmstrip-item')).findIndex(n=>n.getAttribute('aria-current')==='true')",
    );
    const selector = await evaluate(
      `(() => {const a=Array.from(document.querySelectorAll('.glide-filmstrip-item'));const n=a.find(n=>n.getAttribute('aria-current')!=='true' && n.getBoundingClientRect().x>100 && n.getBoundingClientRect().right<innerWidth-100);if(!n)throw new Error('Visible filmstrip neighbor missing');return n.getAttribute('aria-label')})()`,
    );
    await click(
      `.glide-filmstrip-item[aria-label=${JSON.stringify(selector)}]`,
    );
    await delay(350);
    assert.equal((await state()).slideshow.playing, false);
    await click(playButton);
    const strip = await point(".glide-filmstrip");
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...strip,
      deltaX: 1,
      deltaY: 0,
    });
    await delay(350);
    assert.equal((await state()).slideshow.playing, false);
    await record({ selected });

    phase = "held-main-pointer-and-rotation-pause";
    await command({ type: "set-slideshow-delay", value: "1", source: "menu" });
    await ready();
    await click(playButton);
    const beforePointer = (await state()).position;
    const canvas = await point(".glide-main-canvas");
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...canvas });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      ...canvas,
    });
    assert.equal((await state()).slideshow.paused, true);
    await delay(1200);
    assert.equal((await state()).position, beforePointer);
    const released = { x: canvas.x + 12, y: canvas.y };
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      button: "left",
      buttons: 1,
      ...released,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      ...released,
    });
    await delay(400);
    assert.equal((await state()).position, beforePointer);
    await waitFor(
      `${session}.getSnapshot().position!==${beforePointer}`,
      "full interval after release",
      2500,
    );
    await command({ type: "toggle-slideshow", source: "button" });
    await ready();
    if (!(await evaluate(`${session}.getSnapshot().extensionOpen`)))
      await command({ type: "toggle-extension", source: "menu" });
    await command({ type: "set-slideshow-delay", value: "2", source: "menu" });
    await click(playButton);
    const beforeRotation = (await state()).position;
    const rotationSelector =
      ".glide-extension-toolbar .glide-tool-capsule:nth-child(2) button:nth-child(3)";
    await click(rotationSelector);
    assert.equal((await state()).slideshow.paused, true);
    await waitFor(
      `!${session}.getSnapshot().slideshow.paused`,
      "rotation completion",
    );
    await delay(1200);
    assert.equal((await state()).position, beforeRotation);
    await screenshot("wide-toolbar");
    await record();

    phase = "last-slide-and-loop";
    const total = (await state()).total;
    await jump(total);
    await command({ type: "set-slideshow-delay", value: "1", source: "menu" });
    await click(playButton);
    await delay(450);
    assert.equal((await state()).slideshow.playing, true);
    assert.equal((await state()).position, total);
    await waitFor(
      `!${session}.getSnapshot().slideshow.playing`,
      "last slide full interval",
      2500,
    );
    assert.equal((await state()).position, total);
    await settings();
    await click(".glide-submenu [role='menuitemcheckbox']");
    await dismissMenu();
    await click(playButton);
    await waitFor(
      `${session}.getSnapshot().position===1`,
      "loop to first slide",
      3500,
    );
    await command({ type: "toggle-slideshow", source: "button" });
    await record();

    phase = "narrow-settings-layout";
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(400);
    await settings();
    const layout = await evaluate(
      "(() => {const r=document.querySelector('.glide-submenu').getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight}})()",
    );
    assert.ok(
      layout.left >= 0 &&
        layout.right <= layout.width &&
        layout.bottom <= layout.height,
    );
    await screenshot("narrow-settings");
    await dismissMenu();
    await record({ layout });
    await close();

    phase = "native-video-exclusion";
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1365,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await open("native-");
    const inventory = await (
      await fetch(`${host}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            '{findImages(filter:{q:"native-",per_page:25}){images{id visual_files{... on VideoFile{basename video_codec}}}}}',
        }),
      })
    ).json();
    const fixture = inventory.data?.findImages.images.find(
      (image) => image.visual_files[0]?.basename === "native-h264-aac-17.mp4",
    );
    assert.ok(fixture, "The dedicated H.264 fixture is required.");
    report.videoFixture = fixture;
    const videoPosition = await evaluate(
      `${session}.getSnapshot().filmstrip.items.find(i=>i.imageId===${JSON.stringify(fixture.id)})?.position`,
    );
    assert.ok(
      videoPosition > 0,
      "The dedicated native-video fixture is required.",
    );
    await jump(videoPosition);
    await command({ type: "set-slideshow-delay", value: "2", source: "menu" });
    await click(playButton);
    await click(".glide-video-play");
    await waitFor(
      "document.querySelector('.glide-native-video')?.readyState>=2",
      "native video playing",
    );
    assert.equal((await state()).slideshow.playing, false);
    await evaluate("document.querySelector('.glide-native-video').pause()");
    await delay(200);
    assert.equal((await state()).slideshow.playing, false);
    await evaluate("document.querySelector('.glide-native-video').play()");
    await waitFor(
      "!document.querySelector('.glide-native-video')",
      "natural video end",
      12000,
    );
    assert.equal((await state()).slideshow.playing, false);
    await click(".glide-video-play");
    await waitFor(
      "document.querySelector('.glide-native-video')?.readyState>=2",
      "second native video start",
    );
    await click(playButton);
    assert.equal((await state()).slideshow.playing, true);
    assert.equal(
      await evaluate("document.querySelectorAll('.glide-native-video').length"),
      0,
    );
    await record();
    await close();

    phase = "single-image-disabled";
    await open("native-h264-aac-17");
    assert.equal((await state()).total, 1);
    assert.equal(
      await evaluate(
        `document.querySelector(${JSON.stringify(playButton)}).disabled`,
      ),
      true,
    );
    await evaluate("document.activeElement?.blur()");
    await key(" ", "Space");
    assert.equal((await state()).slideshow.playing, false);
    await record();
    await close();

    phase = "twenty-session-cleanups";
    const cleanups = [];
    for (let index = 0; index < 20; index++) {
      await open("native-");
      await click(playButton);
      await close();
      const cleanup = await evaluate(
        "({players:document.querySelectorAll('.glide-native-video').length,portals:document.querySelectorAll('.glide-image-viewer').length,slideshow:window.__lastSlideshowSession.getSnapshot().slideshow,resources:window.__lastSlideshowSession.getSnapshot().media.resources})",
      );
      assert.equal(cleanup.slideshow.playing, false);
      assert.equal(cleanup.portals, 0);
      assert.equal(cleanup.players, 0);
      assert.equal(cleanup.resources.thumbnailBytes, 0);
      assert.equal(cleanup.resources.originalBytes, 0);
      cleanups.push(cleanup);
    }
    report.cases.push({ name: phase, cleanups });
  }
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failure = { phase, message: error.message, stack: error.stack };
  try {
    await screenshot("failure");
    report.failure.state = await state();
  } catch {
    // Preserve the original failure if the viewer has already closed.
  }
  process.exitCode = 1;
} finally {
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  try {
    await send("Target.closeTarget", { targetId: target.id });
  } catch {
    // The owning browser cleanup also releases this target.
  }
  socket.close();
}
console.log(
  JSON.stringify({
    passed: report.passed,
    cases: report.cases.map((c) => c.name),
    failure: report.failure,
    output,
  }),
);
