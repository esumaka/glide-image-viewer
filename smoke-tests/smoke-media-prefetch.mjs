import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const host = process.env.STASH_SMOKE_URL;
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(
  host && cdp && output,
  "Set the host, CDP URL, and evidence directory explicitly.",
);
assert.equal(
  process.platform,
  "win32",
  "Process memory sampling requires Windows",
);
assert.match(process.env.STASH_SMOKE_BROWSER_PID ?? "", /^[1-9]\d*$/);
assert.ok(
  process.env.STASH_SMOKE_BROWSER_PROFILE,
  "Provide the owned browser profile",
);
const execFileAsync = promisify(execFile);
const observations = [];
let browserIdentity;
const ownedBrowserBaseline = await processMemory();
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
    "window.__glide04ImageObservation.generation++; document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(`${state}?.status === 'open'`);
  await evaluate(`(() => {
    const session=${session}; window.__glide04Session=session;
    window.__glide04Stats={samples:0,peaks:{},violations:[]};
    const record=()=>{
      const s=session.getSnapshot(); const r=s.media.resources; const stats=window.__glide04Stats;
      stats.samples++; for(const [key,value] of Object.entries(r)) if(typeof value==='number') stats.peaks[key]=Math.max(stats.peaks[key]??0,value);
      if(r.thumbnailBytes>33554432||r.thumbnailDecodedBytes>67108864||(!r.currentOriginalOversized&&r.originalDecodedBytes>536870912)||r.pendingThumbnailRequests>4||r.pendingOriginalRequests>2||r.pendingOriginalDecodes>1||r.retainedOriginals>3||s.resources.dataRequests>2||s.media.thumbnails.length>51) stats.violations.push({position:s.position,resources:r});
    };
    record();
    window.__glide04Unsubscribe=session.subscribe(record);
  })()`);
}
async function close() {
  await evaluate("document.querySelector('.glide-close-btn').click()");
  await waitFor(
    `!${session} && window.__glide04Session.getSnapshot().status === 'closed'`,
  );
  const closed = await evaluate(
    "({state:window.__glide04Session.getSnapshot().media.resources,data:window.__glide04Session.getSnapshot().resources,stats:window.__glide04Stats,images:document.querySelectorAll('.glide-image-viewer img').length})",
  );
  assert.equal(closed.images, 0);
  assert.deepEqual(closed.stats.violations, []);
  for (const value of Object.values(closed.state))
    assert.ok(value === 0 || value === false);
  for (const value of Object.values(closed.data)) assert.equal(value, 0);
  await evaluate(
    "window.__glide04Unsubscribe(); delete window.__glide04Unsubscribe; delete window.__glide04Session; delete window.__glide04Stats;",
  );
  return closed;
}
async function heap(collectGarbage = false) {
  const beforeCollection = collectGarbage
    ? {
        heap: await send("Runtime.getHeapUsage"),
        dom: await send("Memory.getDOMCounters"),
      }
    : null;
  if (collectGarbage) await send("HeapProfiler.collectGarbage");
  return {
    collectedGarbage: collectGarbage,
    beforeCollection,
    heap: await send("Runtime.getHeapUsage"),
    dom: await send("Memory.getDOMCounters"),
    connected: await evaluate(
      "({elements:document.querySelectorAll('*').length,viewerElements:document.querySelectorAll('.glide-image-viewer *').length,images:document.images.length})",
    ),
    // Dereference only after collection, in a separate browser task.
    releasedImages: collectGarbage
      ? await evaluate(`(() => {
          const observation=window.__glide04ImageObservation;
          const images=[];
          observation.images=observation.images.filter(entry=>{
            const image=entry.image.deref();
            if(!image) return false;
            const source=image.src;
            images.push({
              generation:entry.generation,
              connected:image.isConnected,
              width:image.naturalWidth,
              height:image.naturalHeight,
              complete:image.complete,
              validEmptyPng:source.startsWith('data:image/png;base64,')&&image.complete&&image.naturalWidth===1&&image.naturalHeight===1,
              source:source.slice(0,180),
              sourceLength:source.length,
            });
            return true;
          });
          return {generation:observation.generation,images};
        })()`)
      : null,
  };
}
async function processMemory() {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$expectedRootId = [int]$env:STASH_SMOKE_BROWSER_PID
$expectedProfile = [IO.Path]::GetFullPath($env:STASH_SMOKE_BROWSER_PROFILE)
$processes = @(Get-CimInstance Win32_Process)
$root = $processes | Where-Object { $_.ProcessId -eq $expectedRootId }
if (!$root -or $root.Name -notmatch '^(chrome|msedge)\.exe$') { throw 'Owned browser root is unavailable' }
$profile = [regex]::Match($root.CommandLine, '(?i)(?:^|\s)--user-data-dir=(?:"([^"]+)"|([^\s"]+))')
$actualProfile = if ($profile.Groups[1].Success) { $profile.Groups[1].Value } else { $profile.Groups[2].Value }
if (!$profile.Success -or [IO.Path]::GetFullPath($actualProfile) -ne $expectedProfile) { throw 'Browser profile does not match the owned root' }
$port = [regex]::Match($root.CommandLine, '(?i)(?:^|\s)--remote-debugging-port=(\d+)(?:\s|$)')
if (!$port.Success -or $port.Groups[1].Value -ne $env:GLIDE_SMOKE_CDP_PORT) { throw 'Browser debug port does not match the owned root' }
$owned = [Collections.Generic.HashSet[int]]::new()
[void]$owned.Add($expectedRootId)
do {
  $changed = $false
  foreach ($entry in $processes) {
    if ($owned.Contains([int]$entry.ParentProcessId) -and $owned.Add([int]$entry.ProcessId)) { $changed = $true }
  }
} while ($changed)
$samples = @($processes | Where-Object { $owned.Contains([int]$_.ProcessId) } | ForEach-Object {
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    parentPid = [int]$_.ParentProcessId
    name = $_.Name
    workingSetBytes = [long]$_.WorkingSetSize
    privateCommittedBytes = [long]$_.PrivatePageCount
  }
})
[pscustomobject]@{
  date = [DateTime]::UtcNow.ToString('o')
  rootPid = $expectedRootId
  rootCreatedUtc = $root.CreationDate.ToUniversalTime().ToString('o')
  processCount = $samples.Count
  workingSetBytes = [long](($samples | Measure-Object -Property workingSetBytes -Sum).Sum)
  privateCommittedBytes = [long](($samples | Measure-Object -Property privateCommittedBytes -Sum).Sum)
  processes = $samples
} | ConvertTo-Json -Depth 5 -Compress
`;
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, GLIDE_SMOKE_CDP_PORT: new URL(cdp).port },
    },
  );
  const measured = JSON.parse(stdout.replace(/^\uFEFF/, ""));
  const identity = `${measured.rootPid}:${measured.rootCreatedUtc}`;
  browserIdentity ??= identity;
  assert.equal(
    identity,
    browserIdentity,
    "Owned browser root changed during sampling",
  );
  return measured;
}
async function observe(label, collectGarbage = false) {
  const observation = {
    label,
    phase,
    date: new Date().toISOString(),
    pluginEstimates: await evaluate(`(() => {
      const s=window.__glide04Session?.getSnapshot();
      return s?{status:s.status,position:s.position,media:s.media.resources,data:s.resources}:null;
    })()`),
    browserRuntime: await heap(collectGarbage),
    browserProcesses: await processMemory(),
  };
  observations.push(observation);
  return label;
}
function verifyClosedRuntime(runtime, baseline, pageBaseline) {
  assert.deepEqual(runtime.connected, baseline.connected);
  assert.equal(runtime.dom.jsEventListeners, baseline.dom.jsEventListeners);
  for (const image of runtime.releasedImages.images) {
    assert.equal(image.generation, runtime.releasedImages.generation);
    assert.equal(image.connected, false);
    assert.equal(image.validEmptyPng, true);
  }
  const documents = runtime.dom.documents - pageBaseline.dom.documents;
  assert.ok(
    documents === 0 || documents === 1,
    "Only the identified shared placeholder SVG document may remain cached",
  );
  // The native subtree was identified independently, not fitted to a tolerance.
  // See evidence/04/50-placeholder-document-node-identity.json.
  runtime.namedBrowserCaches = {
    mainPlaceholderSvg: {
      asset: "src/assets/placeholder-main.svg",
      documents,
      nodes: documents * 14,
    },
  };
  assert.equal(
    runtime.dom.nodes - pageBaseline.dom.nodes,
    runtime.releasedImages.images.length + documents * 14,
    "Every additional node must belong to a current empty decoder image or the identified static SVG cache",
  );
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
  await evaluate(`(() => {
    if(typeof WeakRef!=='function') throw new Error('WeakRef is required for image-lifetime observations');
    const createElement=document.createElement;
    const observation={generation:0,images:[],createElement};
    window.__glide04ImageObservation=observation;
    document.createElement=function(...args){
      const element=createElement.apply(this,args);
      if(element.localName==='img') observation.images.push({generation:observation.generation,image:new WeakRef(element)});
      return element;
    };
  })()`);
  await observe("list-baseline", true);
  await open();
  await waitFor(`${state}.media.display === 'original'`);
  await waitFor(
    `${state}.media.resources.pendingRequests === 0 && ${state}.resources.dataRequests === 0`,
  );
  const initial = await sample();
  await observe("prefetch-ready");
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
  await observe("rapid-navigation");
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
  await observe("prefetch-closed", true);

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
        (r) =>
          r.phase === phase &&
          /\/image(?:\?|$)/.test(r.url) &&
          r.canceled &&
          r.receivedBytes > 0,
      ),
    "browser network cancellation after received bytes",
  );
  await observe("after-native-cancellation");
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
  await observe("cancellation-closed", true);

  phase = "repeat-close";
  const baseline = await observe("cycles-baseline", true);
  const closedBaseline = observations.at(-1).browserRuntime;
  const pageBaseline = observations.find(
    (observation) => observation.label === "list-baseline",
  ).browserRuntime;
  for (const observation of observations.filter((entry) =>
    ["prefetch-closed", "cancellation-closed", "cycles-baseline"].includes(
      entry.label,
    ),
  ))
    verifyClosedRuntime(
      observation.browserRuntime,
      closedBaseline,
      pageBaseline,
    );
  const cycles = [];
  for (let index = 0; index < 20; index++) {
    const cycle = index + 1;
    await open();
    await waitFor(`${state}.media.status === 'ready'`);
    const opened = await sample();
    await observe(`cycle-${cycle}-opened`);
    await evaluate(`${session}.dispatch({type:'next',source:'keyboard'})`);
    await waitFor(
      `${state}.position === 2 && ${state}.media.status === 'ready'`,
    );
    const next = await sample();
    const distant = Math.min(opened.totalCount, 51 + index);
    await evaluate(
      `${session}.dispatch({type:'jump',position:${distant},source:'position'})`,
    );
    await waitFor(
      `${state}.position === ${distant} && ${state}.media.status === 'ready'`,
    );
    await evaluate(`(() => {
      const session=${session};
      session.dispatch({type:'previous',source:'keyboard'});
      session.dispatch({type:'next',source:'keyboard'});
    })()`);
    await waitFor(
      `${state}.position === ${distant} && ${state}.media.status === 'ready'`,
    );
    const reversed = await sample();
    await observe(`cycle-${cycle}-navigated`);
    cycles.push({
      cycle,
      opened,
      next,
      distant,
      reversed,
      closed: await close(),
    });
    await observe(`cycle-${cycle}-closed`, true);
    const recycled = observations.at(-1).browserRuntime;
    verifyClosedRuntime(recycled, closedBaseline, pageBaseline);
  }
  const after = await observe("cycles-after", true);
  const finalRuntime = observations.at(-1).browserRuntime;
  verifyClosedRuntime(finalRuntime, closedBaseline, pageBaseline);
  results.push({
    name: "twenty-open-close-cycles",
    cycles,
    baseline,
    after,
  });
  assert.deepEqual(exceptions, []);
  assert.deepEqual(mutations, []);
  const report = {
    date: new Date().toISOString(),
    browser: browser.Browser,
    ownedBrowserBaseline,
    results,
    failures,
    requests: [...requests.values()],
    exceptions,
    mutations,
    observations,
    staticSvgCacheIdentity: {
      asset: "src/assets/placeholder-main.svg",
      intrinsicSize: { width: 480, height: 640 },
      nativeNodeCount: 14,
      nativeNodes: { document: 1, elements: 6, text: 7 },
      retainer: "SVGImage / IsolatedSVGDocumentHost / XMLDocument",
      evidence:
        ".scratch/image-viewer-implementation/evidence/04/50-placeholder-document-node-identity.json",
    },
    sampledBrowserProcessPeaks: {
      workingSetBytes: Math.max(
        ...observations.map((s) => s.browserProcesses.workingSetBytes),
      ),
      privateCommittedBytes: Math.max(
        ...observations.map((s) => s.browserProcesses.privateCommittedBytes),
      ),
    },
    scope:
      "Read-only functional smoke. Plugin estimates, target DOM/JavaScript heap, and the owned Windows browser process tree are separate observations. Process peaks are checkpoint samples, not continuous maxima or a plugin-only allocation. Summed working sets may count shared pages more than once; private committed bytes are not resident memory. Forced garbage collection is limited to closed-state baselines. This is not a decoded-image memory cap, real 10k test, or formal platform acceptance.",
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
        ownedBrowserBaseline,
        results,
        failures,
        requests: [...requests.values()],
        exceptions,
        mutations,
        observations,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await evaluate(`${session}?.close('unmount')`).catch(() => {});
  await evaluate(`(() => {
    const observation=window.__glide04ImageObservation;
    if(observation) document.createElement=observation.createElement;
    delete window.__glide04ImageObservation;
  })()`).catch(() => {});
  socket.close();
  await fetch(`${cdp}/json/close/${target.id}`).catch(() => {});
}
