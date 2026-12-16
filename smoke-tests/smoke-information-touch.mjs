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
let sequence = 0;
const pending = new Map();
const exceptions = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const result = pending.get(message.id);
    if (!result) return;
    pending.delete(message.id);
    if (message.error) result.reject(new Error(JSON.stringify(message.error)));
    else result.resolve(message.result);
  } else if (message.method === "Runtime.exceptionThrown")
    exceptions.push(
      message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text,
    );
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
    await delay(60);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function graphql(query, variables = {}) {
  const response = await fetch(`${host}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const result = await response.json();
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  return result.data;
}
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
const report = { browser: browser.Browser, cases: [], exceptions };
let phase = "startup";
let original;
let fixtureChanged = false;
let localeChanged = false;
const command = (value) =>
  evaluate(`${session}.dispatch(${JSON.stringify(value)})`);
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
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
async function state() {
  return evaluate(`(() => {
    const s=${session}.getSnapshot();
    const rect=selector=>{const n=document.querySelector(selector);if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,hidden:n.hidden};};
    const scroll=document.querySelector('.glide-information-scroll');
    return {imageId:s.image?.id,position:s.position,view:s.view,canvas:s.canvas,informationOpen:s.informationOpen,information:s.information,controls:s.controlsVisible,filmstrip:{visible:s.filmstrip.visible,count:s.filmstrip.items.length},panel:rect('.glide-information-panel'),handle:rect('.glide-drawer-handle'),scroll:{top:scroll.scrollTop,height:scroll.clientHeight,total:scroll.scrollHeight},mainSwipe:{active:s.mainSwipe.active,settling:s.mainSwipe.settling,coordinate:s.mainSwipe.coordinate},inputs:window.__informationInputs?.slice(-20),animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).map(a=>({className:a.effect.target.className,time:a.currentTime,pending:a.pending,easing:a.effect.getTiming().easing.startsWith('linear(')?'linear()':a.effect.getTiming().easing}))};
  })()`);
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
async function settle() {
  await waitFor(
    `!${session}.getSnapshot().information.settling`,
    "information settlement",
  );
  await delay(25);
}
async function info(open) {
  if ((await state()).informationOpen !== open)
    await click(".glide-information-toggle");
  await settle();
}
async function open(index = 1) {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25`,
  });
  await waitFor(
    `document.querySelectorAll('.image-card .preview-button button').length > ${index}`,
    "image list",
  );
  await evaluate(
    `document.querySelectorAll('.image-card .preview-button button')[${index}].click()`,
  );
  await waitFor(
    `Boolean(${session}?.getSnapshot().canvas) && ${session}.getSnapshot().media.status==='ready'`,
    "loaded viewer",
  );
  await delay(220);
}
async function close() {
  await evaluate(`window.__closedInformationSession=${session}`);
  await command({ type: "close", source: "button" });
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer release",
  );
}
async function touch(type, x = 195, y = 350, extra = false) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints:
      type === "touchEnd" || type === "touchCancel"
        ? []
        : [{ x, y, id: 1 }, ...(extra ? [{ x: x + 40, y, id: 2 }] : [])],
  });
}
async function handleDrag(moves, capture = true) {
  const before = await state();
  const x = before.handle.x + before.handle.width / 2;
  const y = before.handle.y + before.handle.height / 2;
  await touch("touchStart", x, y);
  for (const [elapsed, delta] of moves) {
    await delay(elapsed);
    await touch("touchMove", x, y + delta);
  }
  return { before, dragging: capture ? await state() : null, x, y };
}
function near(actual, expected, label, tolerance = 1) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}
async function record(name, value) {
  report.cases.push({ name, ...value });
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
}
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source:
      "window.__informationInputs=[]; for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])window.addEventListener(type,e=>{window.__informationInputs.push({type,time:performance.now(),x:e.clientX,y:e.clientY,target:e.target.className});if(window.__informationInputs.length>60)window.__informationInputs.shift();},true);",
  });
  await send("Page.bringToFront");
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  original = await graphql(
    'query { version { version hash } configuration { interface { language } } findImage(id:"2") { id details } }',
  );
  await writeFile(
    `${output}/fixture-before.json`,
    JSON.stringify(original, null, 2),
  );
  await graphql(
    "mutation Prepare($input:ImageUpdateInput!){imageUpdate(input:$input){id details}}",
    {
      input: {
        id: "2",
        details: Array.from(
          { length: 45 },
          (_, index) =>
            `Information scroll sample ${index + 1}: preserve the main image while reading details.`,
        ).join("\n"),
      },
    },
  );
  fixtureChanged = true;
  assert.equal(
    (await graphql("mutation { reloadPlugins }")).reloadPlugins,
    true,
  );
  await viewport(390, 844);
  await open();
  assert.equal((await state()).imageId, "2");

  if (!process.env.STASH_SMOKE_WIDE_ONLY) {
    phase = "narrow-upward-native";
    const before = await state();
    await touch("touchStart", 195, 370);
    await delay(140);
    await touch("touchMove", 195, 140);
    await delay(140);
    const following = await state();
    assert.equal(following.information.dragging, true);
    assert.equal(following.filmstrip.visible, false);
    assert.deepEqual(following.view, before.view);
    assert.deepEqual(following.canvas, before.canvas);
    near(following.panel.y, 614, "Drawer follows upward progress");
    await touch("touchEnd");
    const released = await state();
    await settle();
    const opened = await state();
    assert.equal(opened.informationOpen, true);
    near(opened.panel.height, 420, "Drawer height");
    near(opened.panel.y, 424, "Drawer final position");
    assert.ok(
      released.animations.some(
        (a) =>
          a.className === "glide-information-panel" && a.easing === "linear()",
      ),
    );
    await screenshot("narrow-open");
    await record(phase, { before, following, released, opened });

    phase = "slow-handle-distance";
    const short = await handleDrag([
      [140, 50],
      [140, 50],
    ]);
    await touch("touchEnd");
    await settle();
    assert.equal((await state()).informationOpen, true);
    const enough = await handleDrag([
      [140, 110],
      [140, 110],
    ]);
    await touch("touchEnd");
    const retracting = await state();
    assert.equal(retracting.informationOpen, false);
    assert.equal(retracting.filmstrip.visible, false);
    await settle();
    const retracted = await state();
    assert.equal(retracted.filmstrip.visible, true);
    assert.ok(retracted.filmstrip.count > 0);
    await screenshot("narrow-retracted");
    await record(phase, { short, enough, retracting, retracted });

    phase = "fast-flick-and-reverse";
    await info(true);
    const flick = await handleDrag(
      [
        [20, 28],
        [12, 84],
      ],
      false,
    );
    await touch("touchEnd");
    await settle();
    assert.equal((await state()).informationOpen, false);
    await info(true);
    const reverse = await handleDrag(
      [
        [140, 160],
        [20, 105],
      ],
      false,
    );
    await touch("touchEnd");
    await settle();
    assert.equal((await state()).informationOpen, true);
    await record(phase, { flick, reverse, final: await state() });

    phase = "native-animation-takeover";
    const closing = await handleDrag([
      [140, 110],
      [140, 110],
    ]);
    await touch("touchEnd");
    await evaluate(
      "document.getAnimations().filter(a=>a.effect?.target?.classList?.contains('glide-information-panel')).forEach(a=>a.pause())",
    );
    const underway = await state();
    assert.equal(underway.information.settling, true);
    const taken = await handleDrag([[20, -70]]);
    await touch("touchEnd");
    await settle();
    assert.equal((await state()).informationOpen, true);
    await record(phase, {
      closing,
      underway,
      taken,
      nativeTimelineHeld: true,
      final: await state(),
    });

    phase = "content-boundaries-and-extra-finger";
    await click(".glide-expand-description");
    await delay(60);
    const scrollBase = await state();
    assert.ok(scrollBase.scroll.total > scrollBase.scroll.height);
    await touch("touchStart", 190, 650);
    await delay(40);
    await touch("touchMove", 190, 520);
    await touch("touchEnd");
    await delay(200);
    const scrolled = await state();
    assert.ok(scrolled.scroll.top > 0);
    assert.deepEqual(scrolled.view, scrollBase.view);
    for (const edge of ["top", "bottom"]) {
      await evaluate(
        `{const n=document.querySelector('.glide-information-scroll');n.scrollTop=${edge === "top" ? "0" : "n.scrollHeight"};}`,
      );
      await touch("touchStart", 190, 650);
      await delay(50);
      await touch("touchMove", 190, edge === "top" ? 740 : 550);
      await touch("touchEnd");
      await delay(100);
      assert.equal((await state()).informationOpen, true);
      assert.deepEqual((await state()).view, scrollBase.view);
    }
    const captured = await handleDrag([[100, 70]]);
    await touch("touchMove", captured.x, captured.y + 70, true);
    await touch("touchMove", captured.x, captured.y + 100, true);
    await touch("touchEnd");
    await settle();
    assert.equal((await state()).informationOpen, false);
    await record(phase, {
      scrollBase,
      scrolled,
      captured,
      final: await state(),
    });

    phase = "outside-tap-and-main-operations";
    await info(true);
    const operationsBefore = await state();
    await command({ type: "zoom-in", source: "button" });
    await delay(200);
    const zoomed = await state();
    assert.ok(zoomed.view.zoom > operationsBefore.view.zoom);
    await command({ type: "set-rotation", rotation: 90, source: "menu" });
    await delay(200);
    assert.equal((await state()).view.rotation, 90);
    await command({ type: "set-rotation", rotation: 0, source: "menu" });
    await command({
      type: "set-view-mode",
      mode: "fit-window",
      source: "menu",
    });
    await delay(220);
    await touch("touchStart", 195, 220);
    await touch("touchEnd");
    await delay(330);
    await settle();
    assert.equal((await state()).informationOpen, false);
    assert.equal((await state()).controls, true);
    await info(true);
    const position = (await state()).position;
    await touch("touchStart", 250, 220);
    await delay(100);
    await touch("touchMove", 120, 220);
    await delay(100);
    await touch("touchEnd");
    await waitFor(`!${session}.getSnapshot().mainSwipe.active`, "main swipe");
    assert.equal((await state()).position, position + 1);
    assert.equal((await state()).filmstrip.visible, false);
    await record(phase, { zoomed, final: await state() });
    await close();

    phase = "long-image-top-and-bottom";
    await open(0);
    await command({ type: "actual-size", source: "menu" });
    await delay(220);
    const longBefore = await state();
    const edgeRuns = [];
    for (const direction of [1, -1]) {
      await evaluate(
        `${session}.handleInput({type:'pointerdown',pointerId:91,pointerType:'mouse',x:0,y:0});${session}.handleInput({type:'pointermove',pointerId:91,pointerType:'mouse',x:0,y:${direction * 2000}});${session}.handleInput({type:'pointerup',pointerId:91,pointerType:'mouse',x:0,y:${direction * 2000}});`,
      );
      const edgeBefore = await state();
      await touch("touchStart", 195, 350);
      await delay(140);
      await touch("touchMove", 195, 180);
      await touch("touchEnd");
      await delay(400);
      const after = await state();
      assert.equal(after.information.visible, false);
      edgeRuns.push({ edgeBefore, after });
    }
    await record(phase, { longBefore, edgeRuns });
    await close();
  } else await close();

  phase = "wide-touch-sidebar-geometry";
  await viewport(1440, 900);
  await open();
  await info(false);
  const wideBefore = await state();
  report.widePreparation = {
    state: wideBefore,
    layout: await send("Page.getLayoutMetrics"),
    hit: await evaluate(
      "({innerWidth,innerHeight,target:document.elementFromPoint(800,500)?.className})",
    ),
  };
  await touch("touchStart", 800, 500);
  await delay(140);
  await touch("touchMove", 800, 230);
  await delay(140);
  await touch("touchEnd");
  await settle();
  await delay(100);
  const wideAfter = await state();
  assert.equal(wideAfter.informationOpen, true);
  near(wideAfter.panel.width, 330, "Sidebar width");
  near(
    wideBefore.canvas.width - wideAfter.canvas.width,
    330,
    "Canvas excludes sidebar",
  );
  assert.equal(wideAfter.filmstrip.visible, true);
  near(
    wideAfter.view.relativeZoom,
    wideBefore.view.relativeZoom,
    "Relative zoom preserved",
  );
  await screenshot("wide-open");
  await record(phase, { wideBefore, wideAfter });
  await close();

  phase = "fallback-reduced-interruption-cleanup";
  await viewport(390, 844);
  await open();
  await evaluate(
    "window.__originalInformationAnimate=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.classList?.contains('glide-information-panel'))throw new Error('Forced rAF boundary');return window.__originalInformationAnimate.apply(this,args);}",
  );
  await click(".glide-information-toggle");
  const fallback = await state();
  assert.equal(fallback.information.settling, true);
  assert.equal(
    fallback.animations.some((a) => a.className === "glide-information-panel"),
    false,
  );
  await settle();
  const interrupted = await handleDrag([[100, 120]]);
  await touch("touchCancel");
  const canceled = await state();
  assert.equal(canceled.informationOpen, true);
  assert.equal(canceled.information.dragging, false);
  await evaluate(
    "Element.prototype.animate=window.__originalInformationAnimate",
  );
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await delay(60);
  await info(false);
  await info(true);
  const reduced = await state();
  assert.equal(reduced.information.settling, false);
  await handleDrag([[50, 120]]);
  await close();
  await touch("touchEnd");
  const cleaned = await evaluate(
    "({portals:document.querySelectorAll('.glide-image-viewer').length,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length,resources:window.__closedInformationSession.getSnapshot().media.resources,status:window.__closedInformationSession.getSnapshot().status})",
  );
  assert.equal(cleaned.portals, 0);
  assert.equal(cleaned.animations, 0);
  assert.equal(cleaned.status, "closed");
  await send("Emulation.setEmulatedMedia", { features: [] });
  await record(phase, { fallback, interrupted, canceled, reduced, cleaned });

  phase = "localized-real-controls";
  for (const [language, label] of [
    ["zh-CN", "拖动手柄收起信息"],
    ["zh-TW", "拖動手柄收起資訊"],
    ["fr-FR", "Drag handle to close information"],
  ]) {
    await graphql(
      "mutation Locale($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
      { input: { language } },
    );
    localeChanged = true;
    await open();
    await info(true);
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-drawer-handle').getAttribute('aria-label')",
      ),
      label,
    );
    await screenshot(`locale-${language}`);
    await close();
  }
  await record(phase, { languages: ["zh-CN", "zh-TW", "fr-FR"] });
  assert.deepEqual(exceptions, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failedPhase = phase;
  report.error = String(error.stack ?? error);
  try {
    report.failure = await state();
    await screenshot("failure");
  } catch {
    /* Keep the original failure. */
  }
} finally {
  try {
    if (
      await evaluate(
        `Boolean(PluginApi?.[Symbol.for('glide-image-viewer.installation')]?.getSession())`,
      )
    )
      await close();
    if (fixtureChanged)
      await graphql(
        "mutation Restore($input:ImageUpdateInput!){imageUpdate(input:$input){id details}}",
        { input: { id: "2", details: original.findImage.details } },
      );
    if (localeChanged)
      await graphql(
        "mutation RestoreLocale($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
        { input: { language: original.configuration.interface.language } },
      );
    const restored = await graphql(
      'query { configuration { interface { language } } findImage(id:"2") { id details } }',
    );
    await writeFile(
      `${output}/fixture-restored.json`,
      JSON.stringify(restored, null, 2),
    );
    assert.deepEqual(restored.findImage, original.findImage);
    assert.equal(
      restored.configuration.interface.language,
      original.configuration.interface.language,
    );
    report.restored = true;
  } catch (error) {
    report.restored = false;
    report.restoreError = String(error.stack ?? error);
    report.passed = false;
  }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  await send("Page.close").catch(() => {});
  socket.close();
}
console.log(
  JSON.stringify(
    {
      passed: report.passed,
      restored: report.restored,
      failedPhase: report.failedPhase,
      cases: report.cases.map((item) => item.name),
      error: report.error,
      restoreError: report.restoreError,
    },
    null,
    2,
  ),
);
if (!report.passed) process.exitCode = 1;
