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
async function preference(value) {
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
  await evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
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
    const image=document.querySelector('.glide-main-media');
    const rect=selector=>{const n=document.querySelector(selector);if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const transform=image?.style.transform??'';
    const capsule=index=>[...document.querySelectorAll('.glide-tool-capsule')[index]?.querySelectorAll('button')??[]].map(n=>({label:n.getAttribute('aria-label'),selected:n.getAttribute('aria-pressed'),disabled:n.disabled}));
    return {id:document.querySelector('.glide-media-feedback')?.dataset.imageId,zoom:Number(transform.match(/scale\\(([^)]+)\\)/)?.[1]),rotation:Number(transform.match(/rotate\\(([^)]+)deg\\)/)?.[1]),percent:document.querySelector('.glide-tool-scale')?.textContent,transform,source:image?.src.slice(0,40),canvas:rect('.glide-main-canvas'),image:rect('.glide-main-media'),toolbar:rect('.glide-extension-toolbar'),counter:rect('.glide-counter'),panel:rect('.glide-information-panel'),rotations:capsule(1),modes:capsule(2),locked:document.querySelector('.glide-tool-capsule button:last-child')?.getAttribute('aria-pressed'),native:document.getAnimations().filter(a=>a.effect?.target===image).map(a=>({time:a.currentTime,duration:a.effect.getTiming().duration,easing:a.effect.getTiming().easing,keyframes:a.effect.getKeyframes().map(k=>k.transform)})),reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
  })()`);
}
async function dimensions(id) {
  const payload = {
    query:
      "query ImageDimensions($id:ID!) { findImage(id:$id) { id visual_files { ... on ImageFile { width height } ... on VideoFile { width height video_codec } } } }",
    variables: { id },
  };
  const result = await evaluate(
    `fetch('/graphql',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(payload)})}).then(r=>r.json())`,
  );
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  const size = result.data.findImage.visual_files[0];
  assert.ok(size?.width > 0 && size.height > 0);
  return size;
}
const clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
function bounds(canvas, size, rotation = 0, mode = "fit-window") {
  const width = Math.abs(rotation) === 90 ? size.height : size.width;
  const height = Math.abs(rotation) === 90 ? size.width : size.height;
  const fit = Math.min(canvas.width / width, canvas.height / height);
  const lower = Math.min(fit, 1);
  const upper = Math.max(fit, 4);
  const requested = {
    "fit-window": fit,
    "fit-width": canvas.width / width,
    "fit-height": canvas.height / height,
    original: 1,
  }[mode];
  return { fit, lower, upper, base: clamp(requested, lower, upper) };
}
function near(actual, expected, label, tolerance = 0.00001) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}
async function open() {
  await click(".image-card .preview-button button");
  await waitFor(
    "document.querySelector('.glide-tool-scale')?.textContent !== '—' && document.querySelector('.glide-main-media')?.style.transform.includes('scale(')",
    "qualified main image",
  );
  await delay(80);
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "closed viewer and history reclamation",
  );
}
async function listeners() {
  const counts = {};
  for (const [expression, types] of [
    [
      "window",
      [
        "blur",
        "resize",
        "popstate",
        "pagehide",
        "pointermove",
        "pointerup",
        "pointercancel",
      ],
    ],
    ["document", ["keydown", "keypress", "keyup", "visibilitychange"]],
  ]) {
    const remote = await send("Runtime.evaluate", { expression });
    const result = await send("DOMDebugger.getEventListeners", {
      objectId: remote.result.objectId,
    });
    counts[expression] = Object.fromEntries(
      types.map((type) => [
        type,
        result.listeners.filter((item) => item.type === type).length,
      ]),
    );
    await send("Runtime.releaseObject", { objectId: remote.result.objectId });
  }
  return counts;
}

async function pose() {
  const current = await state();
  const offset = current.transform.match(
    /translate3d\(([^p]+)px, ([^p]+)px, 0(?:px)?\)/,
  );
  assert.ok(
    offset,
    `The image offset could not be parsed: ${current.transform}`,
  );
  return {
    ...current,
    offset: { x: Number(offset?.[1] ?? 0), y: Number(offset?.[2] ?? 0) },
    controls: await evaluate(
      "!document.querySelector('.glide-image-viewer')?.classList.contains('glide-controls-hidden')",
    ),
    information: await evaluate(
      "!document.querySelector('.glide-information-panel')?.hidden",
    ),
  };
}
const center = (canvas) => ({
  x: canvas.x + canvas.width / 2,
  y: canvas.y + canvas.height / 2,
});
async function mouse(type, point, buttons = 0) {
  await send("Input.dispatchMouseEvent", {
    type,
    ...point,
    button: type === "mouseMoved" ? "none" : "left",
    buttons,
    clickCount: 1,
  });
}
async function tap(point) {
  await mouse("mousePressed", point, 1);
  await mouse("mouseReleased", point);
}
async function doubleTap(point) {
  await tap(point);
  await delay(70);
  await tap(point);
  await delay(240);
}
async function wheel(point, deltaY) {
  await send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...point,
    deltaY,
    deltaX: 0,
  });
}
async function touch(type, points) {
  await send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((point) => ({
      ...point,
      radiusX: 1,
      radiusY: 1,
      force: 1,
    })),
  });
}
async function reset() {
  await click(".glide-tool-scale");
  await delay(220);
}
async function enlarge() {
  await reset();
  await evaluate(
    "(() => {const plus=document.querySelector('.glide-tool-capsule').querySelectorAll('button')[2];for(let i=0;i<40;i++)plus.click();})()",
  );
  await delay(230);
  const current = await pose();
  const size = await dimensions(current.id);
  assert.ok(
    size.width * current.zoom > current.canvas.width + 300 &&
      size.height * current.zoom > current.canvas.height + 180,
    "The existing image must support two-axis pan at its maximum zoom",
  );
  return current;
}
const results = [];
let phase = "startup";
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await viewport(1440, 900);
  await preference("no-preference");
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await send("Page.navigate", {
    url: `${host}/images?sortby=title&perPage=25`,
  });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host image list",
  );
  const baseline = await listeners();
  await open();
  let current = await pose();
  const size = await dimensions(current.id);
  const base = bounds(current.canvas, size).base;
  let point = center(current.canvas);
  phase = "native pointer-anchored wheel and double click";
  const anchor = { x: point.x + 60, y: point.y + 40 };
  await wheel(anchor, -100);
  await delay(220);
  current = await pose();
  const stepped = clamp(
    (Math.floor(base * 10 + 1e-9) + 1) / 10,
    current.canvas.width > 0 ? bounds(current.canvas, size).lower : 0,
    bounds(current.canvas, size).upper,
  );
  near(current.zoom, stepped, "Native wheel target");
  const wheelState = current;
  await doubleTap(anchor);
  current = await pose();
  near(current.zoom, base, "Double click restores default");
  near(current.offset.x, 0, "Default centers x");
  near(current.offset.y, 0, "Default centers y");
  await doubleTap(anchor);
  current = await pose();
  near(
    current.zoom,
    clamp(
      Math.max(base * 2, 1),
      bounds(current.canvas, size).lower,
      bounds(current.canvas, size).upper,
    ),
    "Double click enlarges from the default",
  );
  assert.equal(current.controls, true);
  results.push({ case: phase, wheel: wheelState, enlarged: current });
  await screenshot("01-wheel-double-click");

  phase = "delayed controls and preserved desktop sidebar";
  await delay(350);
  await tap(point);
  await delay(130);
  assert.equal((await pose()).controls, true);
  await delay(200);
  current = await pose();
  assert.equal(current.controls, false);
  assert.equal(current.information, true);
  await waitFor(
    "getComputedStyle(document.querySelector('.glide-top-toolbar-wrapper')).visibility === 'hidden'",
    "completed controls hiding transition",
  );
  const hidden = await evaluate(
    "getComputedStyle(document.querySelector('.glide-top-toolbar-wrapper')).visibility",
  );
  assert.equal(hidden, "hidden");
  await screenshot("02-hidden-controls");
  await tap(point);
  await delay(330);
  assert.equal((await pose()).controls, true);
  results.push({
    case: phase,
    hiddenState: current,
    toolbarVisibility: hidden,
  });

  phase = "mouse pan and conflicting input";
  current = await enlarge();
  point = center(current.canvas);
  const before = current;
  await mouse("mousePressed", point, 1);
  await mouse("mouseMoved", { x: point.x + 50, y: point.y + 30 }, 1);
  await mouse("mouseMoved", { x: point.x + 100, y: point.y + 60 }, 1);
  await delay(40);
  await click(".glide-tool-capsule button", 0);
  await wheel(point, 100);
  await mouse("mouseReleased", { x: point.x + 100, y: point.y + 60 });
  await delay(40);
  current = await pose();
  near(current.offset.x, 100, "Mouse pans x", 1);
  near(current.offset.y, 60, "Mouse pans y", 1);
  near(current.zoom, before.zoom, "Conflicting zoom dropped");
  await delay(230);
  const stationary = await pose();
  near(stationary.offset.x, current.offset.x, "Mouse has no inertia");
  near(stationary.offset.y, current.offset.y, "Mouse has no inertia y");
  assert.equal(current.id, before.id);
  results.push({ case: phase, before, released: current, after: stationary });
  await screenshot("03-mouse-pan");

  phase = "wide-screen native pinch and remaining finger";
  await reset();
  current = await pose();
  point = center(current.canvas);
  await touch("touchStart", [
    { id: 1, x: point.x - 40, y: point.y },
    { id: 2, x: point.x + 40, y: point.y },
  ]);
  await touch("touchMove", [
    { id: 1, x: point.x - 64, y: point.y },
    { id: 2, x: point.x + 64, y: point.y },
  ]);
  await delay(35);
  current = await pose();
  near(current.zoom, base * 1.6, "Pinch is continuous", 0.0001);
  const pinched = current;
  await touch("touchEnd", [{ id: 2, x: point.x + 64, y: point.y }]);
  await touch("touchMove", [{ id: 1, x: point.x - 44, y: point.y + 10 }]);
  await delay(140);
  await touch("touchEnd", []);
  await delay(40);
  current = await pose();
  near(
    current.offset.x,
    clamp(
      pinched.offset.x + 20,
      -Math.max(0, (size.width * current.zoom - current.canvas.width) / 2),
      Math.max(0, (size.width * current.zoom - current.canvas.width) / 2),
    ),
    "Remaining finger respects the horizontal image boundary",
    1,
  );
  near(
    current.offset.y - pinched.offset.y,
    10,
    "Remaining finger starts from the pinched pose",
    1,
  );
  await delay(140);
  const afterPinch = await pose();
  near(afterPinch.offset.x, current.offset.x, "No inherited pinch velocity", 1);
  results.push({ case: phase, pinched, remaining: current, after: afterPinch });
  await screenshot("04-wide-touch-pinch");

  phase = "touch inertia and cancel";
  current = await enlarge();
  point = center(current.canvas);
  await touch("touchStart", [{ id: 1, ...point }]);
  for (let index = 1; index <= 4; index++) {
    await touch("touchMove", [
      { id: 1, x: point.x + index * 15, y: point.y + index * 8 },
    ]);
    await delay(18);
  }
  await touch("touchEnd", []);
  const released = await pose();
  await delay(130);
  current = await pose();
  assert.ok(
    current.offset.x > released.offset.x + 5 &&
      current.offset.y > released.offset.y + 2,
    "Native touch release must continue with pan inertia",
  );
  await touch("touchStart", [{ id: 2, ...point }]);
  const stopped = await pose();
  await delay(180);
  const held = await pose();
  near(held.offset.x, stopped.offset.x, "Fresh press stops inertia", 1);
  await touch("touchMove", [{ id: 2, x: point.x + 25, y: point.y + 10 }]);
  await touch("touchCancel", []);
  const cancelled = await pose();
  await delay(200);
  const afterCancel = await pose();
  near(
    afterCancel.offset.x,
    cancelled.offset.x,
    "Cancel creates no inertia",
    1,
  );
  assert.equal(afterCancel.controls, true);
  results.push({
    case: phase,
    released,
    moving: current,
    stopped,
    cancelled,
    afterCancel,
  });
  await screenshot("05-touch-cancel");

  phase = "resize interruption and mobile drawer outside click";
  await touch("touchStart", [{ id: 3, ...point }]);
  await touch("touchMove", [{ id: 3, x: point.x + 20, y: point.y + 10 }]);
  await viewport(390, 844);
  current = await pose();
  const resized = current;
  await touch("touchMove", [{ id: 3, x: 160, y: 200 }]);
  await touch("touchEnd", []);
  await delay(150);
  current = await pose();
  near(current.zoom, resized.zoom, "Late move cannot restore old geometry");
  near(
    current.offset.x,
    resized.offset.x,
    "Late move cannot restore old drag",
    1,
  );
  const outside = { x: current.canvas.x + current.canvas.width / 2, y: 200 };
  await tap(outside);
  await delay(330);
  current = await pose();
  assert.equal(current.information, false);
  assert.equal(current.controls, true);
  await tap(outside);
  await delay(330);
  assert.equal((await pose()).controls, false);
  await tap(outside);
  await delay(330);
  assert.equal((await pose()).controls, true);
  results.push({ case: phase, resized, after: current });
  await screenshot("06-mobile-outside-tap");

  phase = "reduced motion touch";
  await preference("reduce");
  current = await enlarge();
  point = center(current.canvas);
  await touch("touchStart", [{ id: 4, ...point }]);
  await touch("touchMove", [{ id: 4, x: point.x + 35, y: point.y + 20 }]);
  await delay(20);
  await touch("touchEnd", []);
  const reduced = await pose();
  await delay(180);
  current = await pose();
  near(reduced.offset.x, 35, "Reduced motion still follows the finger", 1);
  near(current.offset.x, reduced.offset.x, "Reduced motion has no inertia", 1);
  assert.equal(current.native.length, 0);
  results.push({ case: phase, released: reduced, after: current });
  await screenshot("07-reduced-touch");
  await close();
  assert.deepEqual(await listeners(), baseline);

  phase = "forced requestAnimationFrame input presentation";
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source:
      "(() => {const animate=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.classList.contains('glide-main-media'))throw new Error('Forced animation capability fallback');return animate.apply(this,args);};})()",
  });
  await preference("no-preference");
  await viewport(1440, 900);
  await send("Page.reload", { ignoreCache: true });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host reload",
  );
  const fallbackBaseline = await listeners();
  await open();
  current = await pose();
  point = center(current.canvas);
  const from = current.zoom;
  await wheel(point, -100);
  await wheel(point, -100);
  await delay(240);
  current = await pose();
  assert.equal(current.native.length, 0);
  assert.ok(current.zoom > from);
  results.push({ case: phase, from, after: current });
  await screenshot("08-forced-raf");
  await close();

  phase = "twenty input-close cycles";
  const cycles = [];
  for (let index = 0; index < 20; index++) {
    await open();
    current = await pose();
    point = center(current.canvas);
    await wheel(point, -100);
    await touch("touchStart", [{ id: 1, ...point }]);
    await touch("touchMove", [{ id: 1, x: point.x + 20, y: point.y + 10 }]);
    await touch("touchCancel", []);
    await close();
    const observation = await evaluate(
      "({portals:document.querySelectorAll('.glide-image-viewer').length,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length})",
    );
    assert.deepEqual(observation, { portals: 0, animations: 0 });
    cycles.push({ cycle: index + 1, ...observation });
  }
  const after = await listeners();
  assert.deepEqual(after, fallbackBaseline);
  results.push({
    case: phase,
    cycles,
    listenersBefore: fallbackBaseline,
    listenersAfter: after,
  });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  const report = {
    passed: true,
    candidate: process.env.STASH_SMOKE_SHA,
    browser: browser.Browser,
    host,
    results,
    exceptions,
    mutations,
    scope:
      "Read-only implementation smoke with native CDP mouse and touch input; not human touch, OS preference or formal platform acceptance",
  };
  await writeFile(
    `${output}/10-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const report = {
    passed: false,
    candidate: process.env.STASH_SMOKE_SHA,
    browser: browser.Browser,
    phase,
    error: String(error?.stack ?? error),
    results,
    exceptions,
    mutations,
  };
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/10-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await send("Target.closeTarget", { targetId: target.id }).catch(() => {});
  socket.close();
}
