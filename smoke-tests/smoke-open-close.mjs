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
    await new Promise((resolve) => setTimeout(resolve, 150));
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

const results = [];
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
    await send("Page.navigate", { url: `${host}${path}` });
    await waitFor(
      `location.pathname === ${JSON.stringify(new URL(path, host).pathname)} && document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')`,
      `${name} preview`,
    );
    const before = await evaluate(
      "({url:location.href,overflow:document.body.style.overflow,react:PluginApi.React.version,reactDOM:PluginApi.ReactDOM.version,title:document.querySelector('.image-card a.image-card-link')?.textContent})",
    );
    await evaluate(
      "document.querySelector('.image-card .preview-button button').click()",
    );
    await waitFor(
      "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
      `${name} image`,
    );
    const opened = await evaluate(
      "({url:location.href,count:document.querySelectorAll('.glide-image-viewer').length,source:document.querySelector('.glide-image-viewer img').src.startsWith('data:image/'),alt:document.querySelector('.glide-image-viewer img').alt,overflow:document.body.style.overflow,close:document.querySelector('.glide-image-viewer .glide-close-btn').getAttribute('aria-label')})",
    );
    assert.equal(opened.url, before.url);
    assert.equal(opened.count, 1);
    assert.equal(opened.source, true);
    assert.equal(opened.overflow, "hidden");
    await screenshot(`01-${name}-desktop`);
    await evaluate(
      "document.querySelector('.glide-image-viewer .glide-close-btn').click()",
    );
    await waitFor(
      "!document.querySelector('.glide-image-viewer')",
      `${name} close`,
    );
    assert.equal(
      await evaluate("document.body.style.overflow"),
      before.overflow,
    );
    assert.equal(await evaluate("location.href"), before.url);
    results.push({ name, before, opened, closed: true });
  }
  await send("Page.navigate", { url: `${host}/images?disp=0` });
  await waitFor(
    "location.pathname === '/images' && document.readyState === 'complete' && document.querySelector('.image-card .preview-button button')",
    "repeat preview",
  );
  const originalOverflow = await evaluate("document.body.style.overflow");
  for (let index = 0; index < 20; index += 1) {
    await evaluate(
      "document.querySelector('.image-card .preview-button button').click()",
    );
    await waitFor(
      "document.querySelectorAll('.glide-image-viewer').length === 1",
      "repeat open",
    );
    await evaluate(
      "document.querySelector('.glide-image-viewer .glide-close-btn').click()",
    );
    await waitFor(
      "!document.querySelector('.glide-image-viewer')",
      "repeat close",
    );
  }
  assert.equal(
    await evaluate("document.body.style.overflow"),
    originalOverflow,
  );
  results.push({
    name: "repeat",
    cycles: 20,
    overlappingViews: false,
    overflowRestored: true,
  });
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    "document.querySelector('.glide-image-viewer .glide-close-btn')",
    "Esc open",
  );
  await evaluate(
    "document.querySelector('.glide-image-viewer .glide-close-btn').focus()",
  );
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
  await waitFor("!document.querySelector('.glide-image-viewer')", "Esc close");
  results.push({ name: "escape", closed: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    "document.querySelector('.glide-image-viewer img:not(.glide-placeholder)')?.naturalWidth > 0",
    "narrow image",
  );
  await screenshot("01-images-narrow-chrome");
  const narrow = await evaluate(
    "({width:document.querySelector('.glide-image-viewer').getBoundingClientRect().width,height:document.querySelector('.glide-image-viewer').getBoundingClientRect().height,viewportWidth:innerWidth,viewportHeight:innerHeight})",
  );
  assert.equal(narrow.width, narrow.viewportWidth);
  assert.equal(narrow.height, narrow.viewportHeight);
  results.push({ name: "narrow-chrome-viewport", ...narrow });
  await evaluate(
    "document.querySelector('.image-card a.image-card-link').click()",
  );
  await waitFor(
    "!document.querySelector('.glide-image-viewer')",
    "route unmount close",
  );
  results.push({ name: "route-unmount", closed: true });
  assert.deepEqual(exceptions, []);
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    host,
    results,
    exceptions,
    scope:
      "Ticket 01 scripted smoke; not formal browser or Android acceptance.",
  };
  await writeFile(
    `${output}/01-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await screenshot("01-smoke-failure");
  const diagnostic = await evaluate(
    "({url:location.href,text:document.body.innerText.slice(0,3000),cards:document.querySelectorAll('.image-card').length,viewers:document.querySelectorAll('.glide-image-viewer').length,api:typeof PluginApi})",
  );
  console.error(JSON.stringify({ diagnostic, exceptions }, null, 2));
  throw error;
} finally {
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`);
}
