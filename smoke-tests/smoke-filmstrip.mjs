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
  await evaluate(
    `(() => {const node=document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if(!node || node.disabled) throw new Error('Control is unavailable: '+${JSON.stringify(selector)}); node.focus();node.click();})()`,
  );
}
async function pointer(selector, index = 0, activate = true) {
  const point = await evaluate(
    `(() => {const node=document.querySelectorAll(${JSON.stringify(selector)})[${index}];if(!node)throw new Error('Pointer target is missing');const r=(${filmstripBounds})(node);const x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,visible:node.contains(document.elementFromPoint(x,y))};})()`,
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
    const rect = ${filmstripBounds};
    const nav=document.querySelector('.glide-filmstrip');
    const canvas=document.querySelector('.glide-main-canvas');
    const buttons=[...document.querySelectorAll('.glide-filmstrip-item')];
    const selected=buttons.find(node=>node.getAttribute('aria-current')==='true');
    const animations=document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).map(animation=>({time:animation.currentTime,duration:animation.effect.getTiming().duration,easing:animation.effect.getTiming().easing}));
    return {position:Number(document.querySelector('.glide-counter-current')?.textContent),total:Number(document.querySelector('.glide-counter-total')?.textContent),id:document.querySelector('.glide-media-feedback')?.dataset.imageId,canvas:rect(canvas),nav:rect(nav),hidden:nav?.hidden,selected:rect(selected),transform:document.querySelector('.glide-main-media')?.style.transform,animations,mainAnimations:document.getAnimations().filter(animation=>animation.effect?.target===document.querySelector('.glide-main-media')).length,items:buttons.map(node=>({position:Number(node.getAttribute('aria-label').match(/\\d+/)?.[0]),selected:node===selected,rect:rect(node),opacity:Number(getComputedStyle(node).opacity),url:node.querySelector('img').src.slice(0,100),fit:getComputedStyle(node.querySelector('img')).objectFit}))};
  })()`);
}
function near(actual, expected, label, tolerance = 0.05) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label}: ${actual} != ${expected}`,
  );
}
function centered(value) {
  near(
    value.selected.x + value.selected.width / 2,
    value.canvas.x + value.canvas.width / 2,
    "Filmstrip centerline",
  );
}
function bounded(value) {
  const visible = value.items.filter(
    (item) =>
      item.rect.x < value.nav.x + value.nav.width &&
      item.rect.x + item.rect.width > value.nav.x,
  );
  assert.ok(visible.length > 0);
  assert.equal(value.items[0].position, Math.max(1, visible[0].position - 5));
  assert.equal(
    value.items.at(-1).position,
    Math.min(value.total, visible.at(-1).position + 5),
  );
  assert.equal(
    new Set(value.items.map((item) => item.position)).size,
    value.items.length,
  );
}
async function navigate(path = "/images?disp=0&sortby=title&perPage=25") {
  await send("Page.navigate", { url: `${host}${path}` });
  await waitFor(
    "document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "host image list",
  );
}
async function open() {
  await click(".image-card .preview-button button");
  await waitFor(
    "document.querySelector('.glide-filmstrip') && document.querySelector('.glide-main-media')?.style.transform.includes('scale(')",
    "viewer and measured filmstrip",
  );
  await delay(150);
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    "viewer cleanup",
  );
}
async function jump(position) {
  await click(".glide-counter");
  await evaluate(
    `(() => {const node=document.querySelector('.glide-jump-input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,${JSON.stringify(String(position))});node.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await click(".glide-jump-button");
  await waitFor(
    `Number(document.querySelector('.glide-counter-current')?.textContent)===${position}`,
    "jump target",
  );
}
async function key(key, code, windowsVirtualKeyCode) {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode,
  });
}
async function api(query, variables = {}) {
  const response = await fetch(`${host}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const value = await response.json();
  assert.equal(value.errors, undefined, JSON.stringify(value.errors));
  return value.data;
}
async function filmstripFrames(interrupt = false) {
  return evaluate(`(async () => {
    const buttons=[...document.querySelectorAll('.glide-filmstrip-item')];
    const selected=buttons.findIndex(node=>node.getAttribute('aria-current')==='true');
    const next=buttons[selected+1];const nextPosition=Number(next.getAttribute('aria-label').match(/\\d+/)[0]);
    const position=node=>{const r=(${filmstripBounds})(node);return {x:r.x,y:r.y,width:r.width,height:r.height};};
    next.click();
    const native=document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).map(animation=>({duration:animation.effect.getTiming().duration,easing:animation.effect.getTiming().easing}));
    const start=performance.now();const frames=[];let takeover=null;let done=false;
    while(performance.now()-start<550){
      await new Promise(requestAnimationFrame);
      if(${interrupt} && !done && performance.now()-start>=90){
        const before=position(next);buttons[selected+2].click();const after=position(next);takeover={before,after};done=true;
      }
      frames.push({time:performance.now()-start,selected:position(next),active:document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).length});
    }
    return {nextPosition,native,frames,takeover,position:Number(document.querySelector('.glide-counter-current').textContent)};
  })()`);
}
const results = [];
let phase = "startup";
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await viewport(1440, 900);
  await navigate();
  await open();
  phase = "desktop";
  let value = await state();
  assert.ok(value.total > 100);
  centered(value);
  bounded(value);
  near(value.selected.height, 56, "Desktop height");
  near(900 - value.nav.y - value.nav.height, 15, "Desktop bottom");
  near(
    value.nav.y + value.nav.height - value.selected.y - value.selected.height,
    8,
    "Desktop lift",
  );
  assert.ok(
    value.items.every(
      (item) => item.fit === "cover" && !item.url.startsWith("http"),
    ),
  );
  await screenshot("01-desktop-first");
  results.push({ phase, state: value });

  phase = "current-selection";
  await click('[aria-label="Zoom in 10%"]');
  await delay(220);
  const pose = (await state()).transform;
  await pointer('.glide-filmstrip-item[aria-current="true"]');
  await delay(50);
  assert.equal((await state()).transform, pose);
  results.push({ phase, pose });

  phase = "native-continuity";
  const trajectory = await filmstripFrames(true);
  await writeFile(
    `${output}/native-trajectory.json`,
    JSON.stringify(trajectory, null, 2),
  );
  assert.ok(trajectory.native.length > 0);
  assert.ok(
    trajectory.native.every(
      (animation) =>
        animation.duration === 350 &&
        animation.easing === "cubic-bezier(0.25, 0.13, 0.26, 0.98)",
    ),
  );
  for (const property of ["x", "y", "width"])
    near(
      trajectory.takeover.before[property],
      trajectory.takeover.after[property],
      `Takeover ${property}`,
      0.1,
    );
  assert.equal(trajectory.position, trajectory.nextPosition + 1);
  await waitFor(
    "document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).length===0",
    "final native filmstrip shape after late dimensions",
  );
  value = await state();
  await writeFile(
    `${output}/native-final-state.json`,
    JSON.stringify(value, null, 2),
  );
  centered(value);
  bounded(value);
  assert.equal(value.animations.length, 0);
  assert.equal(value.mainAnimations, 0);
  await writeFile(
    `${output}/native-trajectory.json`,
    JSON.stringify(trajectory, null, 2),
  );
  await screenshot("02-native-selection");
  results.push({ phase, state: value });

  phase = "remote-last-and-wrap";
  await jump(value.total);
  await delay(80);
  value = await state();
  centered(value);
  bounded(value);
  assert.equal(value.items.at(-1).position, value.total);
  assert.equal(value.animations.length, 0);
  await screenshot("03-last-centered");
  await evaluate("document.activeElement?.blur()");
  await key("ArrowRight", "ArrowRight", 39);
  await delay(80);
  value = await state();
  assert.equal(value.position, 1);
  centered(value);
  bounded(value);
  assert.equal(value.items[0].position, 1);
  assert.equal(value.animations.length, 0);
  results.push({ phase, state: value });

  phase = "sidebar-centerline";
  const beforeSidebar = value;
  await pointer(".glide-information-toggle");
  await delay(250);
  value = await state();
  centered(value);
  assert.ok(value.canvas.width > beforeSidebar.canvas.width);
  await pointer(".glide-information-toggle");
  await delay(250);
  value = await state();
  centered(value);
  results.push({ phase, state: value });

  phase = "responsive-breakpoint";
  await viewport(1024, 900);
  value = await state();
  centered(value);
  near(value.selected.height, 56, "1024 height");
  await viewport(1023, 900);
  value = await state();
  assert.equal(
    value.hidden,
    true,
    "The open mobile drawer hides the filmstrip",
  );
  await pointer(".glide-information-close");
  await delay(400);
  value = await state();
  centered(value);
  near(value.selected.height, 46, "1023 height");
  near(
    value.items.find((item) => !item.selected).rect.width,
    34.5,
    "Narrow normal width",
  );
  near(900 - value.nav.y - value.nav.height, 12, "Narrow bottom");
  await viewport(390, 844);
  value = await state();
  centered(value);
  const mobileWidth = value.canvas.width;
  await click(".glide-information-toggle");
  await delay(200);
  value = await state();
  assert.equal(value.hidden, true, "The mobile drawer hides the filmstrip");
  near(value.canvas.width, mobileWidth, "Mobile drawer canvas width");
  await screenshot("04-mobile");
  results.push({ phase, state: value });
  await pointer(".glide-information-close");
  await delay(400);

  phase = "fallback";
  await evaluate(
    "window.__filmstripAnimate=Element.prototype.animate;Element.prototype.animate=function(...args){if(this.closest?.('.glide-filmstrip'))throw new Error('Forced filmstrip animation failure');return window.__filmstripAnimate.apply(this,args);}",
  );
  const fallback = await filmstripFrames();
  assert.equal(fallback.native.length, 0);
  assert.ok(
    fallback.frames.some(
      (frame) =>
        Math.abs(frame.selected.y - fallback.frames.at(-1).selected.y) > 0.5,
    ),
  );
  await evaluate(
    "Element.prototype.animate=window.__filmstripAnimate;delete window.__filmstripAnimate",
  );
  value = await state();
  centered(value);
  bounded(value);
  await writeFile(
    `${output}/fallback-trajectory.json`,
    JSON.stringify(fallback, null, 2),
  );
  await screenshot("05-fallback");
  results.push({ phase, state: value });

  phase = "reduced-motion";
  await preference("reduce");
  await evaluate(
    "(() => {const nodes=[...document.querySelectorAll('.glide-filmstrip-item')];const at=nodes.findIndex(node=>node.getAttribute('aria-current')==='true');nodes[at+1].click();})()",
  );
  value = await state();
  centered(value);
  assert.equal(value.animations.length, 0);
  await preference("no-preference");
  results.push({ phase, state: value });

  phase = "hidden-and-restore";
  await pointer(".glide-main-canvas");
  await delay(650);
  value = await state();
  assert.equal(value.hidden, true);
  assert.equal(value.animations.length, 0);
  const hiddenPosition = value.position;
  await evaluate("document.activeElement?.blur()");
  await key("ArrowRight", "ArrowRight", 39);
  await delay(30);
  await pointer(".glide-main-canvas");
  await delay(650);
  value = await state();
  assert.equal(value.position, hiddenPosition + 1);
  assert.equal(value.hidden, false);
  centered(value);
  results.push({ phase, state: value });

  phase = "late-real-data";
  await viewport(1440, 900);
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 1500,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await jump(350);
  value = await state();
  assert.equal(value.id, undefined);
  const unknown = value.items.find((item) => item.position === 351);
  assert.ok(unknown.url.startsWith("data:image/svg+xml"));
  await click(`.glide-filmstrip-item[aria-label="Select image 351"]`);
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await waitFor(
    "Number(document.querySelector('.glide-counter-current').textContent)===351 && document.querySelector('.glide-media-feedback')?.dataset.imageId",
    "late target data",
  );
  await delay(400);
  value = await state();
  centered(value);
  bounded(value);
  assert.equal(value.position, 351);
  const actual = await api(
    'query { findImages(filter:{sort:"title",direction:ASC,per_page:1000}) { images { id } } }',
  );
  const ordered = actual.findImages.images;
  assert.equal(value.id, ordered[350].id);
  await screenshot("06-late-data");
  results.push({ phase, state: value });
  await close();

  phase = "single-and-two";
  const smallInputs = [];
  for (const [query, expected] of [
    ["DT223780", 1],
    ["1 MonVert Nature Walk", 2],
  ]) {
    const actual = await api(
      "query($q:String!) { findImages(filter:{q:$q,per_page:50}) { count images { id title } } }",
      { q: query },
    );
    assert.equal(actual.findImages.count, expected);
    await navigate(
      `/images?disp=0&sortby=title&perPage=25&q=${encodeURIComponent(query)}`,
    );
    await open();
    value = await state();
    assert.equal(value.total, expected);
    assert.equal(value.hidden, expected === 1);
    if (expected === 2) {
      assert.equal(value.items.length, 2);
      centered(value);
      await click(".glide-filmstrip-item:not([aria-current])");
      await delay(400);
      value = await state();
      centered(value);
      assert.equal(value.items.length, 2);
      await screenshot("07-two-images");
    }
    smallInputs.push({
      query,
      expected,
      records: actual.findImages.images,
      state: value,
    });
    await close();
  }
  results.push({ phase, inputs: smallInputs });

  phase = "bounded-selection-history";
  await navigate();
  await open();
  const historyStates = [];
  for (let index = 0; index < 12; index++) {
    await jump(100 + index * 20);
    for (let step = 0; step < 5; step++) {
      await evaluate(
        "(() => {const nodes=[...document.querySelectorAll('.glide-filmstrip-item')];const at=nodes.findIndex(node=>node.getAttribute('aria-current')==='true');nodes[at+1].click();})()",
      );
      await delay(35);
    }
    await waitFor(
      "document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).length===0",
      "selection settling",
    );
    value = await state();
    centered(value);
    bounded(value);
    historyStates.push({
      position: value.position,
      nodes: value.items.length,
      animations: value.animations.length,
    });
  }
  results.push({ phase, states: historyStates });
  await close();

  phase = "repeated-cleanup";
  await navigate();
  const iterations = [];
  for (let index = 0; index < 20; index++) {
    await open();
    await evaluate(
      "document.querySelector('.glide-filmstrip-item:not([aria-current])').click()",
    );
    await close();
    const resources = await evaluate(
      "({portals:document.querySelectorAll('.glide-image-viewer').length,animations:document.getAnimations().filter(animation=>animation.effect?.target?.closest?.('.glide-filmstrip')).length})",
    );
    assert.deepEqual(resources, { portals: 0, animations: 0 });
    iterations.push(resources);
  }
  results.push({ phase, iterations });
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  assert.equal(mutations.length, 0, JSON.stringify(mutations));
  await writeFile(
    `${output}/report.json`,
    JSON.stringify(
      { browser: browser.Browser, results, exceptions, mutations },
      null,
      2,
    ),
  );
  console.log(`Filmstrip smoke passed: ${results.length} scenarios.`);
} catch (error) {
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/failure.json`,
    JSON.stringify(
      {
        phase,
        error: String(error),
        state: await state().catch(() => null),
        exceptions,
        mutations,
        results,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await send("Page.close").catch(() => {});
  socket.close();
}
