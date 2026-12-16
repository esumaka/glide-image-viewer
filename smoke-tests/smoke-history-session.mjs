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
const pending = new Map();
const exceptions = [];
let nextId = 0;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callbacks = pending.get(message.id);
    pending.delete(message.id);
    if (message.error)
      callbacks?.reject(new Error(JSON.stringify(message.error)));
    else callbacks?.resolve(message.result);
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
  });
  if (result.exceptionDetails)
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text,
    );
  return result.result.value;
}
async function waitFor(expression, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function navigate(path) {
  await send("Page.navigate", { url: `${host}${path}` });
  await waitFor(
    `location.pathname === ${JSON.stringify(new URL(path, host).pathname)} && document.readyState === 'complete' && document.querySelectorAll('.image-card .preview-button button').length >= 3`,
    "image list",
  );
}
async function open(index = 0) {
  await evaluate(
    `document.querySelectorAll('.image-card .preview-button button')[${index}].click()`,
  );
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "viewer image",
  );
}
async function closeTo(state) {
  await evaluate(
    "document.querySelector('.glide-image-viewer .glide-close-btn').click()",
  );
  await waitFor(
    `!document.querySelector('.glide-image-viewer') && JSON.stringify(history.state) === ${JSON.stringify(state)}`,
    "close and history reclamation",
  );
}
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
async function shortcut() {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "U",
    code: "KeyU",
    windowsVirtualKeyCode: 85,
    modifiers: 11,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "U",
    code: "KeyU",
    windowsVirtualKeyCode: 85,
    modifiers: 11,
  });
}

const results = [];
let failure;
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  for (const [name, path] of [
    ["images", "/images?disp=0&sortby=random_12345&perPage=25&p=2"],
    ["gallery", "/galleries/1?disp=0&sortby=title&sortdir=desc&perPage=25"],
    ["performer", "/performers/4/images?disp=0&sortby=title&perPage=25"],
  ]) {
    await navigate(path);
    await evaluate(
      "history.replaceState({...history.state, smokeHost: { preserved: true }}, '', location.href)",
    );
    const before = await evaluate(
      "({url:location.href,length:history.length,state:JSON.stringify(history.state),overflow:document.body.style.overflow})",
    );
    await open();
    const marker = await evaluate("JSON.stringify(history.state)");
    assert.notEqual(marker, before.state);
    assert.equal(await evaluate("history.length"), before.length + 1);
    assert.equal(await evaluate("location.href"), before.url);
    assert.deepEqual(await evaluate("history.state.smokeHost"), {
      preserved: true,
    });
    await evaluate(
      "document.querySelector('.image-card .preview-button button').click()",
    );
    assert.equal(await evaluate("history.length"), before.length + 1);
    await screenshot(`05-${name}-open`);
    await evaluate("history.back()");
    await waitFor(
      `!document.querySelector('.glide-image-viewer') && JSON.stringify(history.state) === ${JSON.stringify(before.state)}`,
      "Back closes at list",
    );
    assert.equal(await evaluate("location.href"), before.url);
    await evaluate("history.forward()");
    await waitFor(
      `JSON.stringify(history.state) === ${JSON.stringify(marker)}`,
      "Forward reaches old marker",
    );
    assert.equal(
      await evaluate("Boolean(document.querySelector('.glide-image-viewer'))"),
      false,
    );
    assert.equal(
      await evaluate("document.body.style.overflow"),
      before.overflow,
    );
    results.push({
      name,
      before,
      marker,
      backClosedAtList: true,
      forwardStayedClosed: true,
      duplicateIgnored: true,
    });
  }

  await navigate("/images?disp=0&sortby=title&perPage=25");
  const beforeReopen = await evaluate(
    "({length:history.length,state:JSON.stringify(history.state),url:location.href})",
  );
  const lastTitle = await evaluate(
    "document.querySelectorAll('.image-card-preview-image')[2].getAttribute('alt')",
  );
  await evaluate(
    "{ const buttons = document.querySelectorAll('.image-card .preview-button button'); buttons[0].click(); buttons[1].click(); buttons[2].click(); }",
  );
  await waitFor(
    `document.querySelectorAll('.glide-image-viewer').length === 1 && document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0 && document.querySelector('.glide-image-viewer img').alt === ${JSON.stringify(lastTitle)}`,
    "last continuous open",
  );
  assert.equal(await evaluate("history.length"), beforeReopen.length + 1);
  await closeTo(beforeReopen.state);
  results.push({
    name: "continuous-reopen",
    finalTitle: lastTitle,
    oneMarker: true,
    latestRequestWon: true,
  });

  const foreignBase = await evaluate("JSON.stringify(history.state)");
  await open();
  await evaluate(
    "history.pushState({...history.state, key: 'smoke-other-popup', otherPopup: { untouched: true }}, '', location.href)",
  );
  const foreign = await evaluate("JSON.stringify(history.state)");
  await evaluate(
    "document.querySelector('.glide-image-viewer .glide-close-btn').click()",
  );
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "foreign entry close",
  );
  assert.equal(await evaluate("JSON.stringify(history.state)"), foreign);
  await evaluate("history.back()");
  await waitFor(
    "history.state.key !== 'smoke-other-popup'",
    "foreign entry Back",
  );
  assert.equal(
    await evaluate("Boolean(document.querySelector('.glide-image-viewer'))"),
    false,
  );
  results.push({
    name: "foreign-history",
    foreign,
    unchangedOnClose: true,
    inertOnReturn: true,
    originalState: foreignBase,
  });

  await navigate("/images?disp=0&sortby=title&perPage=25");
  const pausedState = await evaluate("JSON.stringify(history.state)");
  await evaluate(
    "{ window.__historySmoke = { count: 0, overflow: document.body.style.getPropertyValue('overflow'), priority: document.body.style.getPropertyPriority('overflow') }; const input = document.body.appendChild(document.createElement('input')); input.id = 'history-smoke-focus'; input.focus(); document.body.style.setProperty('overflow', 'clip', 'important'); PluginApi.libraries.Mousetrap.bind('ctrl+alt+shift+u', () => { window.__historySmoke.count += 1; }); PluginApi.libraries.Mousetrap.pause(); }",
  );
  await open();
  assert.equal(
    await evaluate("document.activeElement.id"),
    "history-smoke-focus",
  );
  await closeTo(pausedState);
  assert.equal(
    await evaluate("document.activeElement.id"),
    "history-smoke-focus",
  );
  assert.equal(
    await evaluate("document.body.style.getPropertyValue('overflow')"),
    "clip",
  );
  assert.equal(
    await evaluate("document.body.style.getPropertyPriority('overflow')"),
    "important",
  );
  await evaluate("document.querySelector('#history-smoke-focus').remove()");
  await shortcut();
  assert.equal(await evaluate("window.__historySmoke.count"), 0);
  await evaluate("PluginApi.libraries.Mousetrap.unpause()");
  await shortcut();
  assert.equal(await evaluate("window.__historySmoke.count"), 1);
  await evaluate(
    "{ PluginApi.libraries.Mousetrap.unbind('ctrl+alt+shift+u'); const state = window.__historySmoke; if (state.overflow) document.body.style.setProperty('overflow', state.overflow, state.priority); else document.body.style.removeProperty('overflow'); delete window.__historySmoke; }",
  );
  results.push({
    name: "paused-shortcuts-scroll-focus",
    pausedPreserved: true,
    enabledControlPassed: true,
    exactScrollRestored: true,
    focusPreserved: true,
  });

  const baseline = await evaluate(
    "({state:JSON.stringify(history.state),overflow:document.body.style.overflow,length:history.length})",
  );
  for (let index = 0; index < 20; index += 1) {
    await open(index % 3);
    await closeTo(baseline.state);
    assert.equal(
      await evaluate("document.body.style.overflow"),
      baseline.overflow,
    );
  }
  results.push({
    name: "repeat",
    cycles: 20,
    stateRestoredEveryCycle: true,
    baseline,
  });

  await open();
  const destination = await evaluate(
    "document.querySelector('.image-card a.image-card-link').getAttribute('href')",
  );
  await evaluate(
    "document.querySelector('.image-card a.image-card-link').click()",
  );
  await waitFor(
    `location.pathname === ${JSON.stringify(destination)} && !document.querySelector('.glide-image-viewer')`,
    "host detail navigation",
  );
  await screenshot("05-navigated");
  results.push({
    name: "host-navigation",
    destination,
    closed: true,
    actualPath: await evaluate("location.pathname"),
  });
  assert.deepEqual(exceptions, []);
} catch (error) {
  failure = String(error.stack ?? error);
  await screenshot("05-smoke-failure");
  console.error(failure);
} finally {
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    host,
    results,
    exceptions,
    failure,
    scope:
      "Ticket 05 scripted real-host lifecycle smoke; not formal platform or physical Back acceptance.",
  };
  await writeFile(
    `${output}/05-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`);
}
if (failure) process.exitCode = 1;
