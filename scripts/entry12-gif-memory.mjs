import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9990";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9228";
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(output, "Provide a fresh evidence directory");
assert.match(process.env.STASH_SMOKE_BROWSER_PID ?? "", /^[1-9]\d*$/);
assert.ok(process.env.STASH_SMOKE_BROWSER_PROFILE);
const execFileAsync = promisify(execFile);
let browserIdentity;
await mkdir(output, { recursive: true });
const report = {
  observations: [],
  animation: [],
  exceptions: [],
  passed: false,
};
const events = [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let sequence = 0;
  const pending = new Map();
  const listeners = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) call?.reject(new Error(JSON.stringify(message.error)));
      else call?.resolve(message.result);
    } else listeners.get(message.method)?.(message.params);
  };
  return {
    socket,
    listeners,
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}
const version = await (await fetch(`${cdp}/json/version`)).json();
const browser = await connect(version.webSocketDebuggerUrl);
const target = await (
  await fetch(`${cdp}/json/new?about:blank`, { method: "PUT" })
).json();
const page = await connect(target.webSocketDebuggerUrl);
const controller = "PluginApi[Symbol.for('glide-image-viewer.installation')]";
const session = `${controller}.getSession()`;
const state = `${session}?.getSnapshot()`;
async function evaluate(expression) {
  const result = await page.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function waitFor(expression) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await pause(100);
  }
  throw new Error(`Timed out: ${expression}`);
}
async function observe(label) {
  const dump = await browser.send("Tracing.requestMemoryDump", {
    deterministic: false,
    levelOfDetail: "detailed",
  });
  assert.equal(dump.success, true);
  const processes = await processMemory();
  const processInfo = await browser.send("SystemInfo.getProcessInfo");
  report.observations.push({
    label,
    date: new Date().toISOString(),
    dump,
    plugin: await evaluate(
      `(() => {const s=${state};return s?{status:s.status,imageId:s.image?.id,kind:s.media.kind,display:s.media.display,dimensions:s.media.dimensions,resources:s.media.resources,data:s.resources}:null})()`,
    ),
    runtime: {
      heap: await page.send("Runtime.getHeapUsage"),
      dom: await page.send("Memory.getDOMCounters"),
      connected: await evaluate(
        "({elements:document.querySelectorAll('*').length,viewer:document.querySelectorAll('.glide-image-viewer *').length,images:document.images.length})",
      ),
    },
    browserProcesses: processes,
    rendererProcesses: processes.processes.filter((entry) =>
      processInfo.processInfo.some(
        (info) => info.id === entry.pid && info.type === "renderer",
      ),
    ),
  });
}
let tracing = false;
try {
  report.version = version;
  const response = await fetch(`${host}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query:
        'query {findImages(image_filter:{path:{value:"Glide-Ticket20-Permanent",modifier:INCLUDES}}){count images{id paths{image} visual_files{__typename ...on VideoFile{id path width height video_codec}}}}}',
    }),
  });
  const identity = await response.json();
  assert.equal(identity.errors, undefined);
  assert.equal(identity.data.findImages.count, 1);
  report.image = identity.data.findImages.images[0];
  assert.equal(report.image.visual_files[0].video_codec, "gif");
  browser.listeners.set("Tracing.dataCollected", ({ value }) =>
    events.push(...value),
  );
  await browser.send("Tracing.start", {
    traceConfig: {
      recordMode: "recordUntilFull",
      includedCategories: ["disabled-by-default-memory-infra"],
      memoryDumpConfig: { triggers: [] },
    },
    transferMode: "ReportEvents",
  });
  tracing = true;
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  page.listeners.set("Runtime.exceptionThrown", (details) =>
    report.exceptions.push(details),
  );
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send("Page.navigate", {
    url: `${host}/images?q=Glide-Ticket20-Permanent&perPage=25`,
  });
  await waitFor("document.querySelector('.image-card .preview-button button')");
  await observe("list-before-open");
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    `${state}?.media.kind === 'gif' && ${state}.media.display === 'original' && ${state}.media.resources.pendingRequests === 0`,
  );
  assert.equal(await evaluate(`${state}.image.id`), report.image.id);
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.glide-image-viewer video').length",
    ),
    0,
  );
  await observe("gif-original-ready");
  const clip = await evaluate(
    `(() => {const image=document.querySelector('.glide-main-media');const r=image.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()`,
  );
  const frames = [];
  for (let index = 0; index < 8; index++) {
    const screenshot = await page.send("Page.captureScreenshot", {
      format: "png",
      clip,
    });
    const frame = Buffer.from(screenshot.data, "base64");
    frames.push(frame);
    const file = `animation-${index + 1}.png`;
    await writeFile(`${output}/${file}`, frame);
    report.animation.push({
      file,
      time: new Date().toISOString(),
      bytes: frame.length,
      clip,
    });
    await pause(140);
  }
  assert.ok(
    frames.some((frame) => !frame.equals(frames[0])),
    "Rendered GIF screenshots must change",
  );
  await pause(1200);
  await observe("gif-after-complete-loops");
  const shot = await page.send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    `${output}/gif-playing.png`,
    Buffer.from(shot.data, "base64"),
  );
  await evaluate(
    `window.__gif04Session=${session};document.querySelector('.glide-close-btn').click()`,
  );
  await waitFor(
    `!${session} && window.__gif04Session.getSnapshot().status === 'closed'`,
  );
  report.closed = await evaluate(
    "({media:window.__gif04Session.getSnapshot().media.resources,data:window.__gif04Session.getSnapshot().resources})",
  );
  for (const value of Object.values(report.closed.media))
    assert.ok(value === 0 || value === false);
  for (const value of Object.values(report.closed.data)) assert.equal(value, 0);
  await evaluate("delete window.__gif04Session");
  await observe("closed-natural");
  await page.send("HeapProfiler.collectGarbage");
  await observe("closed-single-gc");
  assert.equal(report.observations.at(-1).runtime.connected.viewer, 0);
  assert.deepEqual(report.exceptions, []);
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await evaluate(
    "globalThis.PluginApi?.[Symbol.for('glide-image-viewer.installation')]?.getSession()?.close('unmount')",
  );
  if (tracing) {
    const completed = new Promise((resolve) =>
      browser.listeners.set("Tracing.tracingComplete", resolve),
    );
    await browser.send("Tracing.end");
    await completed;
    await writeFile(
      `${output}/native-memory-trace.json.gz`,
      gzipSync(JSON.stringify({ traceEvents: events })),
    );
    report.nativeMemoryDumps = events
      .filter((event) => event.ph === "v")
      .map((event) => ({
        pid: event.pid,
        id: event.id,
        timestamp: event.ts,
        level: event.args.dumps.level_of_detail,
        processTotals: event.args.dumps.process_totals,
        allocators: Object.fromEntries(
          Object.entries(event.args.dumps.allocators ?? {}).filter(([name]) =>
            /^web_cache\/Image_resources|^cc\/image_memory|^skia\/sk_resource_cache|^discardable$|^parkable_images$/.test(
              name,
            ),
          ),
        ),
      }));
  }
  await writeFile(
    `${output}/gif-memory-report.json`,
    JSON.stringify(report, null, 2),
  );
  await page
    .send("Target.closeTarget", { targetId: target.id })
    .catch(() => {});
  page.socket.close();
  browser.socket.close();
  console.log(
    JSON.stringify({
      passed: report.passed,
      error: report.error,
      observations: report.observations.length,
      nativeDumpCount: report.nativeMemoryDumps?.length,
    }),
  );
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
