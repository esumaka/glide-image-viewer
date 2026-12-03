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
    `(() => {const n=document.querySelector(${JSON.stringify(selector)});if(!n || n.disabled)throw new Error('Control unavailable: '+${JSON.stringify(selector)});const r=n.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(!r.width||!r.height||!n.contains(document.elementFromPoint(x,y)))throw new Error('Control obscured: '+${JSON.stringify(selector)});return {x,y}})()`,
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
async function tap(selector) {
  const p = await point(selector);
  await send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...p, id: 1 }],
  });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
async function key(key, code = key, extra = {}) {
  const virtualKey = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
    Space: 32,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    KeyA: 65,
  }[code];
  const identity = {
    key,
    code,
    windowsVirtualKeyCode: virtualKey,
    nativeVirtualKeyCode: virtualKey,
    ...extra,
  };
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...identity,
    ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}),
  });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...identity });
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
let originalLanguage;
let preferenceKey;
let originalPreference;
let originalImage;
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
async function viewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await delay(150);
}
async function open(query = "", requireImageOperations = true) {
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=title&perPage=25${query ? `&q=${encodeURIComponent(query)}` : ""}`,
  });
  await waitFor(
    "document.querySelector('.image-card .preview-button button')",
    "image list",
  );
  const card = await point(".image-card");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...card });
  await delay(250);
  await click(".image-card .preview-button button");
  await waitFor(
    `${session}?.getSnapshot().media.display!=='placeholder' && ${session}?.getSnapshot().canvas && (${!requireImageOperations} || ${session}.getSnapshot().view.enabled)`,
    "displayable viewer",
  );
  await delay(400);
}
async function close() {
  await click(".glide-close-btn");
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "viewer closed",
  );
}
async function geometry(prototype = false) {
  const selectors = prototype
    ? {
        canvas: ".viewer-main-area",
        information: ".info-panel-container",
        toolbar: ".top-toolbar",
        informationButton: ".top-toolbar .btn-circle",
        counter: ".badge-counter-capsule",
        menu: ".top-toolbar .mr-1",
        extension: ".extension-toolbar-docked",
        menuPanel: ".menu-panel",
        submenu: ".submenu-flyout",
      }
    : {
        canvas: ".glide-viewer-main-area",
        information: ".glide-information-panel",
        toolbar: ".glide-top-toolbar",
        informationButton: ".glide-information-toggle",
        counter: ".glide-counter",
        menu: ".glide-menu-toggle",
        extension: ".glide-extension-toolbar",
        menuPanel: ".glide-menu-panel",
        submenu: ".glide-submenu",
      };
  return evaluate(
    `(() => {const result={};for(const [key,selector] of Object.entries(${JSON.stringify(selectors)})){const n=document.querySelector(selector);if(!n)continue;const r=n.getBoundingClientRect(),s=getComputedStyle(n);result[key]={x:r.x,y:r.y,width:r.width,height:r.height,color:s.color,background:s.backgroundColor,borderRadius:s.borderRadius,borderWidth:s.borderTopWidth,animation:s.animationName,display:s.display}}return result})()`,
  );
}
async function menuVisual(prototype = false) {
  const selectors = prototype
    ? {
        panel: ".menu-panel",
        submenu: ".submenu-flyout",
        row: ".menu-panel > .submenu-active",
        icon: ".menu-panel > .submenu-active > .menu-item-left svg",
        arrow: ".menu-panel > .submenu-active > .menu-item-right svg",
        choice: ".submenu-flyout > .menu-item-row",
        toggle: ".top-toolbar .mr-1 svg",
        extensionIcon:
          ".menu-panel > .menu-item-row:nth-of-type(5) > .menu-item-left svg",
      }
    : {
        panel: ".glide-menu-panel",
        submenu: ".glide-submenu",
        row: ".submenu-active > .glide-submenu-toggle",
        icon: ".submenu-active > .glide-submenu-toggle .glide-menu-item-left svg",
        arrow: ".submenu-active > .glide-submenu-toggle .glide-menu-arrow",
        choice: ".glide-submenu > .glide-menu-item",
        toggle: ".glide-menu-toggle svg",
        extensionIcon:
          ".glide-menu-panel > button[role=menuitemcheckbox] .glide-menu-item-left svg",
      };
  return evaluate(
    `(() => {const result={};for(const [key,selector] of Object.entries(${JSON.stringify(selectors)})){const n=document.querySelector(selector);if(!n)throw new Error('Missing visual target '+selector);const r=n.getBoundingClientRect(),s=getComputedStyle(n);let height=r.height;if(${prototype}&&key==='row'){const submenu=n.querySelector('.submenu-flyout');if(submenu&&getComputedStyle(submenu).position==='static')height-=submenu.getBoundingClientRect().height+11}result[key]={x:r.x,y:r.y,width:r.width,height,color:s.color,background:s.backgroundColor,borderRadius:s.borderRadius,borderWidth:s.borderTopWidth,icon:n.tagName==='svg'?[...n.classList].find(name=>name.startsWith('tabler-icon-')):null}}return result})()`,
  );
}

function compareMenu(actual, expected, label) {
  for (const name of Object.keys(actual)) {
    for (const dimension of ["x", "y", "width", "height"])
      assert.ok(
        Math.abs(actual[name][dimension] - expected[name][dimension]) <= 1,
        `${label} ${name}.${dimension}: actual ${actual[name][dimension]}, prototype ${expected[name][dimension]}`,
      );
    for (const property of [
      "color",
      "background",
      "borderRadius",
      "borderWidth",
      "icon",
    ])
      assert.equal(
        actual[name][property],
        expected[name][property],
        `${label} ${name}.${property}`,
      );
  }
}
async function menuGroup(name) {
  if (!(await evaluate("!!document.querySelector('.glide-menu-panel')")))
    await click(".glide-menu-toggle");
  const selector = `.glide-menu-group[data-submenu="${name}"] > button`;
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...(await point(selector)),
  });
  await delay(50);
  if (
    !(await evaluate(
      `document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-expanded')==='true'`,
    ))
  )
    await click(selector);
  await delay(200);
}
async function dismissMenu() {
  if (await evaluate("!!document.querySelector('.glide-menu-panel')"))
    await click(".glide-menu-toggle");
}
async function menuChoice(group, index) {
  await menuGroup(group);
  await click(
    `.glide-menu-group[data-submenu="${group}"] .glide-submenu button:nth-of-type(${index})`,
  );
}
async function state() {
  return evaluate(
    `(() => {const s=${session}.getSnapshot();return {position:s.position,view:s.view,canvas:s.canvas,slideshow:s.slideshow,extensionOpen:s.extensionOpen,informationOpen:s.informationOpen,controlsVisible:s.controlsVisible,resources:s.media.resources}})()`,
  );
}
async function layout() {
  return evaluate(
    `(() => {const rect=s=>{const n=document.querySelector(s);if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const selected=document.querySelector('.glide-filmstrip-item[aria-current] .glide-filmstrip-window');const r=selected?.getBoundingClientRect();return {canvas:rect('.glide-main-canvas'),extension:rect('.glide-extension-toolbar'),panel:rect('.glide-information-panel'),menu:rect('.glide-menu-panel'),submenu:rect('.glide-submenu'),selected:r?{center:r.x+r.width/2,height:r.height}:null,filmHidden:document.querySelector('.glide-filmstrip')?.hidden,overflow:document.querySelector('.glide-image-viewer').scrollWidth>innerWidth}})()`,
  );
}
async function record(name, values = {}) {
  report.cases.push({ name, ...values });
}
async function focusVisual(selector) {
  await key("Tab");
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  return evaluate(
    "(() => {const n=document.activeElement,s=getComputedStyle(n);return {shadow:s.boxShadow,outline:s.outlineStyle,offset:s.outlineOffset,radius:s.borderRadius}})()",
  );
}
async function compareLocalizedMenus(
  language,
  prototypeLanguage,
  prototypeUrl,
) {
  await graphql(
    "mutation ControlsVisualLanguage($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
    { input: { language } },
  );
  for (const [width, height] of [
    [1365, 900],
    [390, 844],
  ]) {
    await viewport(width, height);
    await open();
    await menuGroup("view");
    const actual = await menuVisual();
    await screenshot(`visual-menu-${language}-${width}-actual`);
    const actualFocus = await focusVisual(".glide-submenu > .glide-menu-item");
    await screenshot(`visual-focus-${language}-${width}-actual`);
    await dismissMenu();
    await close();
    await send("Page.navigate", {
      url: `${prototypeUrl}?lang=${prototypeLanguage}`,
    });
    await waitFor(
      "document.querySelector('.viewer-container')",
      "localized prototype",
    );
    await click(".top-toolbar .mr-1");
    const row = ".menu-panel > .menu-item-row:nth-of-type(2)";
    if (width >= 423)
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...(await point(row)),
      });
    else await click(row);
    await delay(250);
    const expected = await menuVisual(true);
    await screenshot(`visual-menu-${language}-${width}-prototype`);
    const expectedFocus = await focusVisual(".submenu-flyout > .menu-item-row");
    await screenshot(`visual-focus-${language}-${width}-prototype`);
    await record(`prototype-menu-${language}-${width}`, {
      actual,
      expected,
      actualFocus,
      expectedFocus,
    });
    compareMenu(actual, expected, `${language} ${width}`);
    assert.deepEqual(actualFocus, expectedFocus);
    assert.ok(
      actualFocus.shadow.includes("inset") &&
        actualFocus.shadow.includes("136, 202, 255"),
    );
  }
}
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  const configuration = await graphql(
    "query ControlsConfiguration {configuration{interface{language}} version{version hash}}",
  );
  originalLanguage = configuration.configuration.interface.language;
  report.stash = configuration.version;
  await graphql(
    "mutation ControlsBaselineLanguage($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
    { input: { language: "en-GB" } },
  );
  await viewport(1365, 900);
  await open();
  preferenceKey = await evaluate(
    "'glide-image-viewer:preferences:'+new URL(document.querySelector('base')?.getAttribute('href')??'/',location.origin).href",
  );
  originalPreference = await evaluate(
    `localStorage.getItem(${JSON.stringify(preferenceKey)})`,
  );
  phase = "prototype-geometry";
  const actual = await geometry();
  const actualCounter = await evaluate(
    "({current:document.querySelector('.glide-counter-current').textContent,total:document.querySelector('.glide-counter-total').textContent})",
  );
  await screenshot("wide-before");
  await close();
  const prototypeUrl = process.env.STASH_UI_PROTOTYPE_URL;
  assert.ok(
    prototypeUrl,
    "Set STASH_UI_PROTOTYPE_URL to the approved viewer prototype.",
  );
  await viewport(1365, 900);
  await send("Page.navigate", { url: `${prototypeUrl}?lang=en` });
  await waitFor(
    "document.querySelector('.viewer-container')",
    "approved prototype",
  );
  await delay(400);
  await evaluate(
    `(() => {document.querySelector('.counter-curr').textContent=${JSON.stringify(actualCounter.current)};document.querySelector('.counter-total').textContent=${JSON.stringify(actualCounter.total)}})()`,
  );
  const expected = await geometry(true);
  await screenshot("prototype-wide");
  await record(phase, { actual, expected });
  for (const name of [
    "canvas",
    "toolbar",
    "informationButton",
    "counter",
    "menu",
    "extension",
  ]) {
    for (const dimension of ["x", "y", "width", "height"]) {
      assert.ok(
        Math.abs(actual[name][dimension] - expected[name][dimension]) <= 1,
        `${name}.${dimension}: actual ${actual[name][dimension]}, prototype ${expected[name][dimension]}`,
      );
    }
  }
  phase = "prototype-menu-colors-icons-and-geometry";
  await compareLocalizedMenus("en-GB", "en", prototypeUrl);
  await compareLocalizedMenus("zh-CN", "zh", prototypeUrl);
  await graphql(
    "mutation ControlsActionLanguage($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
    { input: { language: "en-GB" } },
  );
  await viewport(1365, 900);
  await open();
  phase = "real-menu-toolbar-actions";
  await menuChoice("view", 3);
  assert.equal((await state()).view.mode, "fit-height");
  await menuChoice("rotation", 3);
  assert.equal((await state()).view.rotation, 90);
  await menuChoice("zoom", 1);
  assert.equal((await state()).view.feedback.type, "zoom");
  await menuChoice("zoom", 4);
  assert.equal((await state()).view.locked, true);
  await menuGroup("slideshow");
  await click(".glide-stepper-value");
  await key("a", "KeyA", { modifiers: 2 });
  await send("Input.insertText", { text: "2" });
  await key("Enter");
  assert.equal((await state()).slideshow.delay, 2);
  await click('.glide-submenu button[role="menuitemcheckbox"]');
  assert.equal((await state()).slideshow.loop, true);
  const leaf = '.glide-menu-panel > button[role="menuitemcheckbox"]';
  await send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...(await point(leaf)),
  });
  await delay(50);
  assert.equal(
    await evaluate("!!document.querySelector('.glide-submenu')"),
    false,
    "Hovering a root action closes its previous flyout",
  );
  await dismissMenu();
  await record(phase, await state());
  phase = "canvas-850-and-1024-breakpoints";
  const layouts = [];
  for (const width of [1180, 1179, 1024, 1023, 390, 844]) {
    await viewport(width, width === 844 ? 390 : 844);
    await delay(400);
    const s = await state();
    if (!s.extensionOpen) {
      await menuGroup("view");
      await click(leaf);
      await dismissMenu();
    }
    const value = await layout();
    const expectedCanvas = width >= 1024 ? width - 330 : width;
    assert.equal(value.canvas.width, expectedCanvas);
    assert.equal(value.extension.y, expectedCanvas >= 850 ? 10 : 56);
    assert.equal(value.overflow, false);
    if (value.selected)
      assert.ok(
        Math.abs(
          value.selected.center - (value.canvas.x + value.canvas.width / 2),
        ) <= 1,
      );
    layouts.push({ width, ...value });
    await screenshot(`layout-${width}`);
  }
  await viewport(1180, 900);
  await click(".glide-information-toggle");
  await delay(400);
  assert.equal((await layout()).canvas.width, 1180);
  assert.equal((await layout()).extension.y, 10);
  await click(".glide-information-toggle");
  await delay(400);
  assert.equal((await layout()).canvas.width, 850);
  await record(phase, { layouts });
  phase = "menu-399-inline-and-side";
  const menuLayouts = [];
  for (const width of [423, 422, 390, 844]) {
    await viewport(width, width === 844 ? 390 : 844);
    if ((await state()).informationOpen) {
      await click(".glide-information-close");
      await delay(450);
    }
    await menuGroup("slideshow");
    const values = await evaluate(
      `(() => {const n=document.querySelector('.glide-submenu'),s=getComputedStyle(n),r=n.getBoundingClientRect(),p=document.querySelector('.glide-menu-panel').getBoundingClientRect();return {width:innerWidth,position:s.position,radius:s.borderRadius,border:s.borderTopWidth,animation:s.animationName,background:s.backgroundColor,rect:{x:r.x,y:r.y,width:r.width,height:r.height},panel:{x:p.x,y:p.y,width:p.width,height:p.height}}})()`,
    );
    if (width < 423) {
      assert.equal(values.position, "static");
      assert.equal(values.radius, "8px");
      assert.equal(values.border, "0px");
      assert.equal(values.animation, "none");
      assert.equal(values.background, "rgb(37, 43, 54)");
    } else {
      assert.equal(values.position, "absolute");
      assert.equal(values.rect.width, 195);
    }
    assert.ok(
      values.rect.x >= 0 && values.rect.x + values.rect.width <= width + 1,
    );
    await screenshot(`menu-${width}`);
    menuLayouts.push(values);
    await dismissMenu();
  }
  await record(phase, { menuLayouts });
  phase = "touch-menu-placements";
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  for (const width of [423, 422]) {
    await viewport(width, 844);
    await tap(".glide-menu-toggle");
    await tap('.glide-menu-group[data-submenu="view"] > button');
    await delay(200);
    assert.equal(
      await evaluate("document.querySelector('.glide-submenu')!==null"),
      true,
    );
    await tap(
      '.glide-menu-group[data-submenu="view"] .glide-submenu button:nth-of-type(3)',
    );
    assert.equal((await state()).view.mode, "fit-height");
    await tap(
      '.glide-menu-group[data-submenu="view"] .glide-submenu button:nth-of-type(1)',
    );
    assert.equal((await state()).view.mode, "fit-window");
    await screenshot(`touch-menu-${width}`);
    await tap(".glide-menu-toggle");
    await record(phase, { width, view: (await state()).view });
  }
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  phase = "keyboard-priority-and-focus";
  await viewport(390, 844);
  await menuGroup("view");
  await evaluate(
    "document.querySelector('.glide-menu-group[data-submenu=view]>button').focus()",
  );
  const position = (await state()).position;
  await key("ArrowRight");
  assert.equal(
    await evaluate("document.activeElement.getAttribute('aria-label')"),
    "Fit to window",
  );
  await key("ArrowDown");
  assert.equal(
    await evaluate("document.activeElement.getAttribute('aria-label')"),
    "Fit to width",
  );
  await key("Enter");
  assert.equal((await state()).view.mode, "fit-width");
  await key("ArrowLeft");
  assert.equal((await state()).position, position);
  await key("Escape");
  await evaluate(
    "document.querySelector('.glide-fullscreen-btn').previousElementSibling.focus()",
  );
  await key(" ", "Space");
  assert.equal((await state()).slideshow.playing, true);
  await key(" ", "Space");
  assert.equal((await state()).slideshow.playing, false);
  await menuGroup("slideshow");
  await click(".glide-stepper-value");
  const focus = await evaluate(
    "(() => {const n=document.activeElement,s=getComputedStyle(n),p=getComputedStyle(n.parentElement);return {input:n.tagName,outline:s.outlineStyle,shadow:s.boxShadow,parentBorder:p.borderTopWidth,parentColor:p.borderTopColor}})()",
  );
  assert.equal(focus.input, "INPUT");
  assert.equal(focus.shadow, "none");
  assert.equal(focus.parentBorder, "1px");
  await key("ArrowRight");
  assert.equal((await state()).position, position);
  await key("Escape");
  await dismissMenu();
  await record(phase, { position, focus });
  phase = "safe-area-layout";
  await send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 24, left: 30, right: 34, bottom: 20 },
  });
  await viewport(844, 390);
  await menuGroup("view");
  const safe = await layout();
  assert.equal(safe.canvas.width, 844);
  assert.ok(safe.menu.x + safe.menu.width <= 844 - 34 - 12 + 1);
  assert.ok(safe.menu.y >= 52 + 24 - 1);
  await screenshot("safe-area-landscape");
  await dismissMenu();
  await send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 0, left: 0, right: 0, bottom: 0 },
  });
  await record(phase, safe);
  phase = "controls-motion-and-rapid-cleanup";
  await viewport(1365, 900);
  for (const mode of ["native", "raf"]) {
    if (mode === "raf")
      await evaluate(
        "window.__controlsAnimate=Element.prototype.animate;window.__controlsFallbackCalls=0;Element.prototype.animate=function(...args){if(this.matches('.glide-main-media')){window.__controlsFallbackCalls++;throw new Error('Forced external image animation failure')}return window.__controlsAnimate.apply(this,args)}",
      );
    await menuChoice("rotation", 2);
    await menuChoice("zoom", 1);
    await menuChoice("rotation", 4);
    await dismissMenu();
    await delay(400);
    assert.equal((await state()).view.rotation, 180);
    assert.equal(
      await evaluate(
        "document.getAnimations().filter(a=>a.effect?.target?.matches?.('.glide-main-media')).length",
      ),
      0,
    );
    const fallbackCalls =
      mode === "raf" ? await evaluate("window.__controlsFallbackCalls") : 0;
    if (mode === "raf") {
      assert.ok(fallbackCalls > 0);
      await evaluate(
        "Element.prototype.animate=window.__controlsAnimate;delete window.__controlsAnimate;delete window.__controlsFallbackCalls",
      );
    }
    await record(phase, { mode, fallbackCalls, view: (await state()).view });
  }
  await menuChoice("rotation", 2);
  await evaluate(
    "void(window.__controlsMediaChange=new Promise(resolve=>matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',resolve,{once:true})))",
  );
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await evaluate(
    "window.__controlsMediaChange.then(()=>{delete window.__controlsMediaChange;return true})",
  );
  await menuChoice("rotation", 3);
  await menuChoice("zoom", 2);
  assert.equal((await state()).view.rotation, 90);
  assert.equal(
    await evaluate(
      "document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length",
    ),
    0,
  );
  await dismissMenu();
  await waitFor(
    "!document.querySelector('.glide-action-indicator.active')",
    "final feedback cleanup",
    4000,
  );
  await record(phase, { mode: "reduced-motion", view: (await state()).view });
  await send("Emulation.setEmulatedMedia", { features: [] });
  await close();
  phase = "localized-long-metadata-and-writes";
  const fixtures = await graphql(
    'query ControlsFixture {findImages(filter:{per_page:50,sort:"id",direction:ASC}){images{id title details rating100 o_counter}}}',
  );
  originalImage = fixtures.findImages.images.find(
    (image) => image.o_counter === 0,
  );
  assert.ok(
    originalImage,
    "An existing zero-count image is available for a reversible metadata check",
  );
  await writeFile(
    `${output}/fixture-before.json`,
    JSON.stringify(originalImage, null, 2),
  );
  const title = `GLIDE21 ${"Original metadata 原文保留 VeryLongFilenameWithoutBreaks".repeat(12)} TITLE-END`;
  const details = "Original metadata 原文保留。\n".repeat(45);
  await graphql(
    "mutation ControlsFixture($input:ImageUpdateInput!){imageUpdate(input:$input){id title details}}",
    { input: { id: originalImage.id, title, details } },
  );
  const locales = [];
  for (const [language, menu, view, more] of [
    ["zh-CN", "更多选项", "浏览方式", "展开辅助操作"],
    ["zh-TW", "更多選項", "瀏覽方式", "展開輔助操作"],
    ["fr-FR", "More options", "View mode", "More actions"],
  ]) {
    await graphql(
      "mutation ControlsLocale($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
      { input: { language } },
    );
    await viewport(1365, 900);
    await open("GLIDE21");
    await waitFor(
      "document.querySelector('.glide-information-title')?.title.startsWith('GLIDE21') && !!document.querySelector('.glide-rating-number')",
      "long metadata",
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-menu-toggle').getAttribute('aria-label')",
      ),
      menu,
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-o-count-more').getAttribute('aria-label')",
      ),
      more,
    );
    await menuGroup("view");
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-menu-group[data-submenu=view]>button').getAttribute('aria-label')",
      ),
      view,
    );
    await dismissMenu();
    await click(".glide-rating-number");
    await key("a", "KeyA", { modifiers: 2 });
    await send("Input.insertText", { text: "0" });
    await key("Enter");
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-rating-input').getAttribute('aria-invalid')",
      ),
      "true",
    );
    const invalid = await evaluate(
      "document.querySelector('.glide-rating-error').textContent",
    );
    await key("a", "KeyA", { modifiers: 2 });
    await send("Input.insertText", { text: "4.8" });
    await key("Enter");
    await waitFor(
      `${session}.getSnapshot().ratingWrite.status==='idle'`,
      "rating settled",
    );
    const rating = await evaluate(`${session}.getSnapshot().image.rating100`);
    const stars = await evaluate(
      "!!document.querySelector('.glide-rating-stars')",
    );
    assert.equal(rating, stars ? 96 : 48);
    await click(".glide-o-count-trigger");
    await waitFor(
      `${session}.getSnapshot().oCountWrite.status==='idle' && ${session}.getSnapshot().image.o_counter===1`,
      "first count write",
    );
    await click(".glide-o-count-trigger");
    await waitFor(
      `${session}.getSnapshot().oCountWrite.status==='idle' && ${session}.getSnapshot().image.o_counter===2`,
      "two count writes",
    );
    await click(".glide-o-count-more");
    await delay(300);
    await click(".glide-o-count-action");
    await waitFor(
      `${session}.getSnapshot().image.o_counter===1 && ${session}.getSnapshot().oCountWrite.status==='idle'`,
      "count decrement",
    );
    await click(".glide-o-count-action:last-child");
    await waitFor(
      `${session}.getSnapshot().image.o_counter===0 && ${session}.getSnapshot().oCountWrite.status==='idle'`,
      "count reset",
    );
    const server = await graphql(
      "query ControlsSaved($id:ID!){findImage(id:$id){rating100 o_counter}}",
      { id: originalImage.id },
    );
    assert.deepEqual(server.findImage, { rating100: rating, o_counter: 0 });
    const wideTitle = await evaluate(
      "(() => {const n=document.querySelector('.glide-title-label'),s=getComputedStyle(n);return {height:n.getBoundingClientRect().height,lineHeight:parseFloat(s.lineHeight),visible:n.firstElementChild.textContent}})()",
    );
    assert.ok(wideTitle.height <= 3 * wideTitle.lineHeight + 1);
    assert.ok(wideTitle.visible.endsWith("..."));
    await evaluate(
      "document.querySelector('.glide-expand-description').scrollIntoView({block:'center'})",
    );
    const descriptionCanvas = (await layout()).canvas;
    await click(".glide-expand-description");
    assert.equal(
      await evaluate(
        "document.querySelector('.glide-description').classList.contains('expanded')",
      ),
      true,
    );
    assert.deepEqual((await layout()).canvas, descriptionCanvas);
    await evaluate(
      "document.querySelector('.glide-expand-description').scrollIntoView({block:'center'})",
    );
    await click(".glide-expand-description");
    await evaluate(
      "document.querySelector('.glide-information-scroll').scrollTop=0",
    );
    await screenshot(`locale-${language}-wide`);
    await viewport(390, 844);
    await delay(450);
    const narrowTitle = await evaluate(
      "(() => {const n=document.querySelector('.glide-title-label'),s=getComputedStyle(n);return {height:n.getBoundingClientRect().height,lineHeight:parseFloat(s.lineHeight),visible:n.firstElementChild.textContent}})()",
    );
    assert.ok(narrowTitle.height <= narrowTitle.lineHeight + 1);
    assert.ok(narrowTitle.visible.endsWith("TITLE-END"));
    assert.ok(narrowTitle.visible.includes("..."));
    const beforeDrawer = (await layout()).canvas;
    await screenshot(`locale-${language}-narrow`);
    await click(".glide-information-toggle");
    await delay(450);
    assert.deepEqual((await layout()).canvas, beforeDrawer);
    assert.equal(
      (await layout()).filmHidden,
      true,
      "Single image keeps the filmstrip hidden",
    );
    await record(`locale-${language}`, {
      rating,
      invalid,
      wideTitle,
      narrowTitle,
      server,
    });
    locales.push(language);
    await close();
    await send("Network.setBlockedURLs", { urls: ["*/image/*/image*"] });
    await open("GLIDE21");
    await waitFor(
      "document.querySelector('.glide-retry-message')",
      "localized original failure",
    );
    const failure = await evaluate(
      "document.querySelector('.glide-retry-message').textContent",
    );
    assert.equal(
      failure,
      {
        "zh-CN": "原图加载失败，点击重试",
        "zh-TW": "原圖載入失敗，點擊重試",
        "fr-FR": "Original image loading failed. Click to retry.",
      }[language],
    );
    await screenshot(`locale-${language}-failure`);
    await send("Network.setBlockedURLs", { urls: [] });
    await click(".glide-retry-message");
    await waitFor(
      `!document.querySelector('.glide-retry-message') && ${session}.getSnapshot().media.original.status==='ready'`,
      "localized retry",
    );
    await record(`locale-${language}-failure-and-retry`, { failure });
    await close();
  }
  await record(phase, { locales });
  phase = "native-video-slideshow-and-close";
  const videoFixtures = await graphql(
    'query ControlsVideoFixtures {findImages(filter:{per_page:50,q:"native-",sort:"title"}){images{id visual_files{... on VideoFile{video_codec}}}}}',
  );
  const videoFixture = videoFixtures.findImages.images.find(
    (image) => image.visual_files[0]?.video_codec === "h264",
  );
  assert.ok(videoFixture, "An existing native H.264 fixture is available");
  await viewport(1365, 900);
  await open("native-", false);
  await waitFor(
    `${session}.getSnapshot().filmstrip.items.some(item=>item.imageId===${JSON.stringify(videoFixture.id)})`,
    "native video browsing position",
  );
  const videoPosition = await evaluate(
    `${session}.getSnapshot().filmstrip.items.find(item=>item.imageId===${JSON.stringify(videoFixture.id)}).position`,
  );
  await click(".glide-counter");
  await click(".glide-jump-input");
  await key("a", "KeyA", { modifiers: 2 });
  await send("Input.insertText", { text: String(videoPosition) });
  await key("Enter");
  await waitFor(
    `${session}.getSnapshot().image?.id===${JSON.stringify(videoFixture.id)} && !!document.querySelector('.glide-video-play')`,
    "native video play control",
  );
  await click(".glide-video-play");
  await waitFor(
    "document.querySelector('.glide-native-video')?.readyState>=2 && !document.querySelector('.glide-native-video').paused",
    "native video playback",
  );
  const playing = await evaluate(
    "(() => {const n=document.querySelector('.glide-native-video');return {currentTime:n.currentTime,duration:n.duration,controls:n.controls,readyState:n.readyState}})()",
  );
  await click('button[aria-label="Play slideshow (Space)"]');
  assert.equal((await state()).slideshow.playing, true);
  assert.equal((await state()).resources.activeVideoPlayers, 0);
  await click('button[aria-label="Stop slideshow (Space)"]');
  assert.equal((await state()).slideshow.playing, false);
  await screenshot("native-video-slideshow");
  await evaluate(`window.__closedControlsSession=${session}`);
  await close();
  const released = await evaluate(
    "window.__closedControlsSession.getSnapshot().media.resources",
  );
  for (const [name, value] of Object.entries(released))
    if (typeof value === "number") assert.equal(value, 0, name);
  assert.equal(
    await evaluate(
      "document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-image-viewer')).length",
    ),
    0,
  );
  await record(phase, {
    videoId: videoFixture.id,
    videoPosition,
    playing,
    released,
  });
  assert.deepEqual(exceptions, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failedPhase = phase;
  report.error = String(error.stack ?? error);
  try {
    await screenshot("failure");
  } catch {}
  process.exitCode = 1;
} finally {
  await send("Network.setBlockedURLs", { urls: [] }).catch(() => {});
  await evaluate(
    "if(window.__controlsAnimate){Element.prototype.animate=window.__controlsAnimate;delete window.__controlsAnimate}",
  ).catch(() => {});
  if (originalImage) {
    await graphql(
      "mutation RestoreControlsImage($input:ImageUpdateInput!){imageUpdate(input:$input){id title details rating100}}",
      {
        input: {
          id: originalImage.id,
          title: originalImage.title,
          details: originalImage.details,
          rating100: originalImage.rating100,
        },
      },
    );
    await graphql(
      "mutation RestoreControlsCount($id:ID!){imageResetO(id:$id)}",
      { id: originalImage.id },
    );
    const restored = await graphql(
      "query RestoredControlsImage($id:ID!){findImage(id:$id){id title details rating100 o_counter}}",
      { id: originalImage.id },
    );
    assert.deepEqual(restored.findImage, originalImage);
    report.imageRestored = true;
  }
  if (originalLanguage !== undefined) {
    await graphql(
      "mutation RestoreControlsLanguage($input:ConfigInterfaceInput!){configureInterface(input:$input){language}}",
      { input: { language: originalLanguage } },
    );
    const restored = await graphql(
      "query RestoredControlsLanguage {configuration{interface{language}}}",
    );
    assert.equal(restored.configuration.interface.language, originalLanguage);
    report.languageRestored = true;
  }
  if (preferenceKey) {
    await send("Page.navigate", { url: host });
    await waitFor(
      `location.origin==='${new URL(host).origin}'`,
      "preference origin",
    );
    await evaluate(
      originalPreference === null
        ? `localStorage.removeItem(${JSON.stringify(preferenceKey)})`
        : `localStorage.setItem(${JSON.stringify(preferenceKey)},${JSON.stringify(originalPreference)})`,
    );
    report.preferenceRestored =
      (await evaluate(
        `localStorage.getItem(${JSON.stringify(preferenceKey)})`,
      )) === originalPreference;
  }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2));
  await send("Page.close").catch(() => {});
  socket.close();
}
