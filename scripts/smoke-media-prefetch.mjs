import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9990";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9228";
const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/04-evidence";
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
let phase = "opening";
const pending = new Map();
const requests = new Map();
const failures = [];
const exceptions = [];
const mutations = [];
const results = [];
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const call = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) call?.reject(new Error(JSON.stringify(message.error)));
    else call?.resolve(message.result);
  } else if (message.method === "Network.requestWillBeSent") {
    const { requestId, request } = message.params;
    if (/\/image\/[^/]+\/(image|thumbnail)(?:\?|$)/.test(request.url))
      requests.set(requestId, {
        requestId,
        url: request.url,
        phase,
        receivedBytes: 0,
      });
    if (request.postData) {
      try {
        const operation = JSON.parse(request.postData);
        if (/^\s*mutation\b/.test(operation.query ?? ""))
          mutations.push(operation.operationName);
      } catch {
        /* Ignore unrelated request bodies. */
      }
    }
  } else if (message.method === "Network.dataReceived") {
    const request = requests.get(message.params.requestId);
    if (request) request.receivedBytes += message.params.dataLength;
  } else if (message.method === "Network.loadingFailed") {
    const request = requests.get(message.params.requestId);
    if (request)
      failures.push({
        ...request,
        canceled: message.params.canceled,
        error: message.params.errorText,
      });
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(
      message.params.exceptionDetails.exception?.description ??
        message.params.exceptionDetails.text,
    );
  }
};
async function evaluate(expression) {
  const response = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails)
    throw new Error(
      response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text,
    );
  return response.result.value;
}
async function until(check, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const controller = "PluginApi[Symbol.for('glide-image-viewer.installation')]";
const session = `${controller}.getSession()`;
const state = `${session}?.getSnapshot()`;
const waitFor = (expression, label = expression) =>
  until(() => evaluate(`Boolean(${expression})`), label);
const sample = () =>
  evaluate(
    `(() => { const s=${state}; return { position:s.position,totalCount:s.totalCount,imageId:s.image?.id,kind:s.media.kind,display:s.media.display,urlScheme:s.media.url?.split(':')[0],resources:s.media.resources,thumbnails:s.media.thumbnails.map(t=>({imageId:t.imageId,status:t.status})),data:s.resources}; })()`,
  );
async function open() {
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(`${state}?.status === 'open'`);
  await evaluate(`(() => {
    const session=${session}; window.__glide04Session=session;
    window.__glide04Stats={samples:0,peaks:{},violations:[]};
    window.__glide04Unsubscribe=session.subscribe(()=>{
      const s=session.getSnapshot(); const r=s.media.resources; const stats=window.__glide04Stats;
      stats.samples++; for(const [key,value] of Object.entries(r)) if(typeof value==='number') stats.peaks[key]=Math.max(stats.peaks[key]??0,value);
      if(r.thumbnailBytes>33554432||r.thumbnailDecodedBytes>67108864||(!r.currentOriginalOversized&&r.originalDecodedBytes>536870912)||r.pendingThumbnailRequests>4||r.pendingOriginalRequests>2||r.pendingOriginalDecodes>1||r.retainedOriginals>3||s.resources.dataRequests>2||s.media.thumbnails.length>51) stats.violations.push({position:s.position,resources:r});
    });
  })()`);
}
async function close() {
  await evaluate("document.querySelector('.glide-close-btn').click()");
  await waitFor(
    `!${session} && window.__glide04Session.getSnapshot().status === 'closed'`,
  );
  const closed = await evaluate(
    "({state:window.__glide04Session.getSnapshot().media.resources,stats:window.__glide04Stats,images:document.querySelectorAll('.glide-image-viewer img').length})",
  );
  assert.equal(closed.images, 0);
  assert.deepEqual(closed.stats.violations, []);
  for (const value of Object.values(closed.state))
    assert.ok(value === 0 || value === false);
  await evaluate(
    "window.__glide04Unsubscribe(); delete window.__glide04Unsubscribe; delete window.__glide04Session; delete window.__glide04Stats;",
  );
  return closed;
}
async function heap() {
  await send("HeapProfiler.collectGarbage");
  return {
    heap: await send("Runtime.getHeapUsage"),
    dom: await send("Memory.getDOMCounters"),
  };
}
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Page.navigate", {
    url: `${host}/images?sortby=path&sortdir=asc&perPage=25`,
  });
  await waitFor("document.querySelector('.image-card .preview-button button')");
  await open();
  await waitFor(`${state}.media.display === 'original'`);
  await waitFor(
    `${state}.media.resources.pendingRequests === 0 && ${state}.resources.dataRequests === 0`,
  );
  const initial = await sample();
  assert.equal(initial.urlScheme, "data");
  assert.ok(initial.thumbnails.length > 1);
  assert.ok(initial.totalCount > 3);
  const initialUrl = await evaluate("location.href");
  await evaluate("document.querySelector('.glide-nav-right').click()");
  await waitFor(
    `${state}.position === 2 && ${state}.media.display === 'original'`,
  );
  const next = await sample();
  await evaluate(`(() => {
    const session=${session};
    for(let index=0;index<8;index++) session.dispatch({type:'next',source:'keyboard'});
    for(let index=0;index<8;index++) session.dispatch({type:'previous',source:'keyboard'});
  })()`);
  await evaluate(`${session}.dispatch({type:'previous',source:'keyboard'})`);
  await waitFor(
    `${state}.position === 1 && ${state}.media.display === 'original'`,
  );
  assert.equal(await evaluate("location.href"), initialUrl);
  for (const position of [
    initial.totalCount,
    1,
    Math.ceil(initial.totalCount / 2),
    1,
    initial.totalCount,
    1,
  ])
    await evaluate(
      `${session}.dispatch({type:'jump',position:${position},source:'position'})`,
    );
  await waitFor(
    `${state}.position === 1 && ${state}.media.display === 'original'`,
  );
  const rapid = await sample();
  await evaluate(
    `${session}.dispatch({type:'set-originals-paused',paused:true,source:'filmstrip'})`,
  );
  assert.notEqual((await sample()).display, "original");
  await evaluate(
    `${session}.dispatch({type:'set-originals-paused',paused:false,source:'filmstrip'})`,
  );
  await waitFor(`${state}.media.display === 'original'`);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    `${output}/04-prefetch.png`,
    Buffer.from(shot.data, "base64"),
  );
  results.push({
    name: "circular-prefetch-navigation-pause",
    initial,
    next,
    rapid,
    closed: await close(),
  });

  phase = "transport-cancel";
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 50,
    downloadThroughput: 50 * 1024,
    uploadThroughput: -1,
  });
  await open();
  await until(
    () =>
      [...requests.values()].some(
        (r) =>
          r.phase === phase &&
          /\/image(?:\?|$)/.test(r.url) &&
          r.receivedBytes > 0,
      ),
    "real original response bytes",
  );
  const beforeJump = await sample();
  const distant = Math.min(
    beforeJump.totalCount,
    Math.max(4, Math.ceil(beforeJump.totalCount / 2)),
  );
  await evaluate(
    `${session}.dispatch({type:'jump',position:${distant},source:'position'})`,
  );
  await until(
    () =>
      failures.some(
        (r) => r.phase === phase && r.canceled && r.receivedBytes > 0,
      ),
    "browser network cancellation after received bytes",
  );
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await waitFor(
    `${state}.position === ${distant} && ${state}.media.status === 'ready'`,
  );
  results.push({
    name: "transport-cancel-after-bytes",
    beforeJump,
    after: await sample(),
    cancellation: failures.filter((r) => r.phase === phase && r.canceled),
    closed: await close(),
  });

  phase = "repeat-close";
  const baseline = await heap();
  const cycles = [];
  for (let index = 0; index < 20; index++) {
    await open();
    await waitFor(`${state}.media.status === 'ready'`);
    cycles.push(await close());
  }
  results.push({
    name: "twenty-open-close-cycles",
    cycles,
    baseline,
    after: await heap(),
  });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    results,
    failures,
    requests: [...requests.values()],
    exceptions,
    mutations,
    scope:
      "Read-only functional smoke. Plugin resource estimates and CDP JavaScript heap/DOM are separate observations; not a decoded-image process-memory cap, real 10k test, or formal platform acceptance.",
  };
  await writeFile(
    `${output}/04-smoke-report.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        result: "passed",
        scenarios: results.map((result) => result.name),
        requests: requests.size,
        exceptions,
        mutations,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await writeFile(
    `${output}/04-smoke-failure-${Date.now()}.json`,
    JSON.stringify(
      {
        error: String(error),
        phase,
        results,
        failures,
        requests: [...requests.values()],
        exceptions,
        mutations,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await evaluate(`${session}?.close('unmount')`).catch(() => {});
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`).catch(() => {});
}
