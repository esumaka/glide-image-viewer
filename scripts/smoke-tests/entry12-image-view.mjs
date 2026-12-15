import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9990";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9230";
const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/09-evidence";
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
    width: Math.min(width, 1280),
    height: Math.min(height, 600),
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
  await click(".glide-information-toggle");
  await delay(400);
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "closed viewer and history reclamation",
  );
}
async function keyEscape() {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
}
async function listeners() {
  const counts = {};
  for (const [expression, types] of [
    ["window", ["blur", "resize", "popstate", "pagehide"]],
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

const results = [];
let phase = "startup";
try {
  await send("Page.enable");
  await send("Page.bringToFront");
  await send("Runtime.enable");
  await send("Network.enable");
  await viewport(1440, 900);
  await preference("no-preference");
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=path&perPage=25&p=2&q=Image-Dimensions`,
  });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host image list",
  );
  const baseline = await listeners();
  await open();
  let current = await state();
  let size = await dimensions(current.id);
  let geometry = bounds(current.canvas, size);
  near(current.zoom, geometry.base, "Original-size default zoom");
  assert.ok(current.source && current.image.width > 0);
  results.push({ case: "original-dimension-default", size, state: current });
  phase = "native zoom continuation";
  let expected = current.zoom;
  for (let index = 0; index < 3; index++)
    expected = clamp(
      (Math.floor(expected * 10 + 1e-9) + 1) / 10,
      geometry.lower,
      geometry.upper,
    );
  await evaluate(
    "(() => {const button=document.querySelector('.glide-tool-capsule').querySelectorAll('button')[2];button.click();button.click();button.click();})()",
  );
  const active = await state();
  assert.equal(active.native.length, 1);
  assert.equal(active.native[0].duration, 180);
  await delay(250);
  current = await state();
  near(current.zoom, expected, "Continuous committed zoom target");
  assert.equal(current.percent, `${Math.round(expected * 100)}%`);
  results.push({ case: phase, active, state: current });
  phase = "absolute rotation";
  const relative = current.zoom / geometry.base;
  await evaluate(
    "(() => {const button=document.querySelectorAll('.glide-tool-capsule')[1].querySelectorAll('button')[2];button.click();button.click();})()",
  );
  await delay(250);
  current = await state();
  geometry = bounds(current.canvas, size, 90);
  near(
    current.zoom,
    clamp(relative * geometry.base, geometry.lower, geometry.upper),
    "Rotated relative zoom",
  );
  assert.equal(current.rotation, 90);
  assert.equal(current.rotations[2].selected, "true");
  near(current.image.width, size.height * current.zoom, "Rotated width", 1);
  results.push({ case: phase, state: current });
  await screenshot("23-desktop-rotated");
  phase = "menu modes and independent 100%";
  await click(".glide-menu-toggle");
  await click('.glide-menu-group[data-submenu="view"] > button');
  await click(".glide-submenu button", 1);
  await delay(250);
  current = await state();
  geometry = bounds(current.canvas, size, 90, "fit-width");
  near(current.zoom, geometry.base, "Fit-width mode");
  assert.equal(current.modes[1].selected, "true");
  await click('.glide-menu-group[data-submenu="zoom"] > button');
  await click(".glide-submenu button", 2);
  await delay(250);
  current = await state();
  near(
    current.zoom,
    clamp(1, geometry.lower, geometry.upper),
    "Independent 100%",
  );
  assert.equal(current.modes[1].selected, "true");
  await keyEscape();
  assert.equal(
    await evaluate("Boolean(document.querySelector('.glide-submenu'))"),
    false,
  );
  await keyEscape();
  assert.equal(
    await evaluate("Boolean(document.querySelector('.glide-image-viewer'))"),
    true,
  );
  assert.equal(
    await evaluate("Boolean(document.querySelector('.glide-menu-panel'))"),
    false,
  );
  await click(".glide-tool-scale");
  await delay(250);
  near((await state()).zoom, geometry.base, "Percentage reset");
  results.push({ case: phase, state: await state() });
  phase = "locked navigation and desktop canvas";
  const locked = (await state()).zoom;
  await click(".glide-tool-capsule button", 3);
  await click(".glide-nav-right");
  await waitFor(
    `document.querySelector('.glide-media-feedback')?.dataset.imageId !== ${JSON.stringify(current.id)} && document.querySelector('.glide-tool-scale')?.textContent !== '—'`,
    "next image",
  );
  await delay(150);
  current = await state();
  size = await dimensions(current.id);
  geometry = bounds(current.canvas, size, 90, "fit-width");
  near(
    current.zoom,
    clamp(locked, geometry.lower, geometry.upper),
    "Locked original percentage",
  );
  const beforePanel = current;
  const beforeRelative = current.zoom / geometry.base;
  await click(".glide-information-toggle");
  await delay(250);
  current = await state();
  near(
    current.canvas.width - beforePanel.canvas.width,
    330,
    "Desktop sidebar width",
    1,
  );
  geometry = bounds(current.canvas, size, 90, "fit-width");
  near(
    current.zoom,
    clamp(beforeRelative * geometry.base, geometry.lower, geometry.upper),
    "Desktop canvas relative zoom",
  );
  results.push({ case: phase, before: beforePanel, after: current });
  phase = "mobile drawer and toolbar breakpoints";
  await viewport(390, 844);
  const beforeDrawer = await state();
  await click(".glide-information-toggle");
  await delay(100);
  current = await state();
  assert.deepEqual(current.canvas, beforeDrawer.canvas);
  near(current.zoom, beforeDrawer.zoom, "Overlay drawer does not rebase zoom");
  near(current.panel.height, 420, "Mobile drawer height", 1);
  await screenshot("24-mobile-drawer");
  const breakpoints = [];
  for (const width of [1179, 1180]) {
    await viewport(width, 900);
    current = await state();
    near(current.canvas.width, width - 330, "Measured canvas width", 1);
    near(
      current.toolbar.y,
      width === 1179 ? 56 : 10,
      "Toolbar docking breakpoint",
      1,
    );
    breakpoints.push(current);
  }
  results.push({
    case: phase,
    beforeDrawer,
    afterDrawer: await state(),
    breakpoints,
  });
  phase = "menu width and keyboard";
  const menus = [];
  for (const width of [423, 422]) {
    await viewport(width, 844);
    if (
      !(await evaluate("Boolean(document.querySelector('.glide-menu-panel'))"))
    )
      await click(".glide-menu-toggle");
    if (!(await evaluate("Boolean(document.querySelector('.glide-submenu'))")))
      await click('.glide-menu-group[data-submenu="view"] > button');
    await delay(220);
    const menu = await evaluate(
      "(() => {const wrapper=document.querySelector('.glide-menu-wrapper');const node=document.querySelector('.glide-submenu');const r=node.getBoundingClientRect();return {available:wrapper.getBoundingClientRect().width,position:getComputedStyle(node).position,x:r.x,width:r.width};})()",
    );
    near(menu.available, width - 24, "Actual available menu width", 1);
    assert.equal(menu.position, width === 423 ? "absolute" : "static");
    assert.ok(menu.x >= 0);
    menus.push(menu);
    await screenshot(`25-menu-${width - 24}`);
  }
  await keyEscape();
  await keyEscape();
  results.push({ case: phase, menus });
  phase = "native pointer menu hover and activation";
  await viewport(1440, 900);
  await pointer(".glide-menu-toggle");
  await pointer('.glide-menu-group[data-submenu="view"] > button', 0, false);
  await waitFor(
    "document.querySelector('.glide-menu-group[data-submenu=view] > button')?.getAttribute('aria-expanded') === 'true'",
    "desktop view submenu hover",
  );
  await pointer(
    '.glide-menu-group[data-submenu="rotation"] > button',
    0,
    false,
  );
  await waitFor(
    "document.querySelector('.glide-menu-group[data-submenu=rotation] > button')?.getAttribute('aria-expanded') === 'true'",
    "desktop rotation submenu hover",
  );
  await pointer(".glide-submenu button", 3);
  await delay(220);
  assert.equal((await state()).rotation, 180);
  await screenshot("25-desktop-pointer-menu");
  await pointer(".glide-menu-toggle");
  await viewport(390, 844);
  await pointer(".glide-menu-toggle");
  await pointer('.glide-menu-group[data-submenu="view"] > button', 0);
  await pointer(".glide-submenu button", 2);
  await delay(220);
  const pointerState = await state();
  assert.equal(
    await evaluate(
      "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession().getSnapshot().view.mode",
    ),
    "fit-height",
  );
  await pointer(".glide-menu-toggle");
  results.push({ case: phase, state: pointerState });
  phase = "reduced motion propagation";
  await evaluate(
    "(() => {const s=PluginApi[Symbol.for('glide-image-viewer.installation')].getSession();if(!s.getSnapshot().extensionOpen)s.dispatch({type:'toggle-extension',source:'menu'})})()",
  );
  await preference("reduce");
  await click(".glide-tool-capsule button", 0);
  current = await state();
  assert.equal(current.reduced, true);
  assert.equal(current.native.length, 0);
  const reduced = current;
  await preference("no-preference");
  await click(".glide-tool-capsule button", 2);
  const changing = await state();
  const preferenceStarted = Date.now();
  await preference("reduce");
  current = await state();
  assert.equal(current.native.length, 0);
  results.push({
    case: phase,
    reduced,
    changing,
    settled: current,
    preferenceElapsedMs: Date.now() - preferenceStarted,
  });
  await close();
  assert.deepEqual(await listeners(), baseline);
  phase = "forced requestAnimationFrame continuation";
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source:
      "(() => {const original=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.classList.contains('glide-main-media'))throw new Error('Forced animation capability fallback');return original.apply(this,args);};})()",
  });
  await preference("no-preference");
  await viewport(1440, 900);
  await send("Page.reload", { ignoreCache: true });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host reload",
  );
  const rafBaseline = await listeners();
  await open();
  const from = await state();
  size = await dimensions(from.id);
  geometry = bounds(from.canvas, size);
  expected = clamp(
    (Math.floor(from.zoom * 10 + 1e-9) + 1) / 10,
    geometry.lower,
    geometry.upper,
  );
  const intermediate = await evaluate(
    "(async () => {document.querySelector('.glide-tool-capsule').querySelectorAll('button')[2].click();await new Promise(resolve=>setTimeout(resolve,75));return {transform:document.querySelector('.glide-main-media').style.transform,animations:document.getAnimations().filter(a=>a.effect?.target===document.querySelector('.glide-main-media')).length};})()",
  );
  assert.equal(intermediate.animations, 0);
  const intermediateZoom = Number(
    intermediate.transform.match(/scale\(([^)]+)\)/)?.[1],
  );
  assert.ok(intermediateZoom > from.zoom && intermediateZoom < expected);
  await delay(220);
  current = await state();
  near(current.zoom, expected, "rAF target");
  results.push({ case: phase, from, intermediate, state: current });
  await screenshot("26-forced-raf");
  await close();
  phase = "twenty open-close cycles";
  const cycles = [];
  for (let index = 0; index < 20; index++) {
    await open();
    await click(".glide-tool-capsule button", 2);
    await close();
    const observation = await evaluate(
      "({portals:document.querySelectorAll('.glide-image-viewer').length,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length})",
    );
    assert.deepEqual(observation, { portals: 0, animations: 0 });
    cycles.push({ cycle: index + 1, ...observation });
  }
  const after = await listeners();
  assert.deepEqual(after, rafBaseline);
  results.push({
    case: phase,
    cycles,
    listenersBefore: rafBaseline,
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
    latestState: await state().catch(() => null),
    scope: "Read-only implementation smoke; not formal platform acceptance",
  };
  await writeFile(
    `${output}/09-smoke-report.json`,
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
    `${output}/09-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.error(JSON.stringify(report, null, 2));
  process.exitCode = 1;
} finally {
  await send("Target.closeTarget", { targetId: target.id }).catch(() => {});
  socket.close();
}
