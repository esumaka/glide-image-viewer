import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { filmstripBounds } from "./filmstrip-bounds.mjs";

const host = process.env.STASH_SMOKE_URL ?? "http://127.0.0.1:9990";
const cdp = process.env.STASH_CDP_URL ?? "http://127.0.0.1:9236";
const output = process.env.STASH_SMOKE_OUTPUT ?? ".tmp/12-wheel-evidence";
const recording = process.env.STASH_WHEEL_RECORD === "1";
if (recording && !process.stdin.isTTY)
  throw new Error("Wheel recording requires an interactive terminal.");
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
    awaitPromise: true,
    returnByValue: true,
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
async function waitFor(expression) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(100);
  }
  throw new Error(`Timed out: ${expression}`);
}
async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(`${output}/${name}.png`, Buffer.from(data, "base64"));
}
const stateExpression = `(() => {
  const main=document.querySelector('.glide-main-media');
  const selected=document.querySelector('.glide-filmstrip-item[aria-current]');
  const rect=${filmstripBounds};
  return {position:Number(document.querySelector('.glide-counter-current')?.textContent),total:Number(document.querySelector('.glide-counter-total')?.textContent),selected:rect(selected),canvas:rect(document.querySelector('.glide-main-canvas')),nodes:document.querySelectorAll('.glide-filmstrip-item').length,mainAnimations:document.getAnimations().filter(a=>a.effect?.target===main).length,filmAnimations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-filmstrip')).length,mainWidth:main?.naturalWidth,zoom:document.querySelector('.glide-tool-scale')?.textContent,title:document.querySelector('.glide-info-title')?.textContent};
})()`;
async function state() {
  return evaluate(stateExpression);
}
async function wheel(deltaY, deltaX = 0, deltaMode = 0, extra = {}) {
  return evaluate(
    `(async () => {const e=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:${deltaY},deltaX:${deltaX},deltaMode:${deltaMode},...${JSON.stringify(extra)}}); document.querySelector('.glide-filmstrip-item[aria-current]').dispatchEvent(e);await new Promise(requestAnimationFrame);return {consumed:e.defaultPrevented,position:Number(document.querySelector('.glide-counter-current')?.textContent)};})()`,
  );
}
async function jump(position) {
  await evaluate(`document.querySelector('.glide-counter').click()`);
  await evaluate(
    `(() => {const node=document.querySelector('.glide-jump-input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,'${position}');node.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await evaluate(`document.querySelector('.glide-jump-button').click()`);
  await waitFor(
    `Number(document.querySelector('.glide-counter-current')?.textContent)===${position}`,
  );
}
const results = [];
let phase = "startup";
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.bringToFront");
  if (recording) {
    await send("Emulation.clearDeviceMetricsOverride");
  } else {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
  await send("Page.navigate", {
    url: `${host}/images?disp=0&sortby=path&perPage=25&q=ENTRY%20COVERAGE`,
  });
  await waitFor(
    "document.readyState==='complete' && document.querySelector('.image-card .preview-button button')",
  );
  await evaluate(
    "document.querySelector('.image-card .preview-button button').click()",
  );
  await waitFor(
    "document.querySelector('.glide-filmstrip-item[aria-current]') && document.querySelector('.glide-main-media')?.naturalWidth>0",
  );
  await evaluate("document.querySelector('.glide-information-toggle').click()");
  await delay(400);
  if (recording) {
    if (await evaluate("document.querySelector('.glide-filmstrip').hidden")) {
      await evaluate(
        "document.querySelector('.glide-information-close')?.click()",
      );
    }
    await waitFor("!document.querySelector('.glide-filmstrip').hidden");
    await evaluate(
      "document.querySelector('.glide-information-toggle').click()",
    );
    await delay(400);
    await screenshot("ready");
    await evaluate(`(() => {
      window.__glideWheelRecording=[];
      window.__glideWheelFrames=[];
      window.__glideWheelController=new AbortController();
      const frame=()=>{
        const node=document.querySelector('.glide-filmstrip-item[aria-current]');
        const canvas=document.querySelector('.glide-main-canvas');
        if(node && canvas){
          const r=(${filmstripBounds})(node);
          const c=canvas.getBoundingClientRect();
          const animation=document.getAnimations().find(item=>item.effect?.target===node);
          window.__glideWheelFrames.push({time:performance.now(),position:Number(document.querySelector('.glide-counter-current')?.textContent),x:r.x,width:r.width,error:r.x+r.width/2-c.x-c.width/2,clock:animation?.currentTime??null,pending:animation?.pending??null,startTime:animation?.startTime??null,timeline:document.timeline.currentTime});
        }
        window.__glideWheelFrame=requestAnimationFrame(frame);
      };
      window.__glideWheelFrame=requestAnimationFrame(frame);
      document.querySelector('.glide-filmstrip').addEventListener('wheel',event=>{
        const value={time:performance.now(),trusted:event.isTrusted,deltaX:event.deltaX,deltaY:event.deltaY,deltaMode:event.deltaMode,wheelDelta:event.wheelDelta,wheelDeltaX:event.wheelDeltaX,wheelDeltaY:event.wheelDeltaY,ctrl:event.ctrlKey,meta:event.metaKey,before:Number(document.querySelector('.glide-counter-current')?.textContent)};
        window.__glideWheelRecording.push(value);
        requestAnimationFrame(()=>{value.after=Number(document.querySelector('.glide-counter-current')?.textContent);value.consumed=event.defaultPrevented;});
      },{capture:true,signal:window.__glideWheelController.signal});
    })()`);
    await writeFile(
      `${output}/ready.json`,
      JSON.stringify(
        {
          target: target.id,
          url: await evaluate("location.href"),
          browser: browser.Browser,
          state: await state(),
        },
        null,
        2,
      ),
    );
    console.log(
      `Wheel recording ready on target ${target.id}; press Enter here after physical input.`,
    );
    await new Promise((resolve) => process.stdin.once("data", resolve));
    process.stdin.pause();
    await evaluate(
      "window.__glideWheelController.abort();cancelAnimationFrame(window.__glideWheelFrame)",
    );
    await writeFile(
      `${output}/physical-frames.json`,
      JSON.stringify(await evaluate("window.__glideWheelFrames"), null, 2),
    );
    await writeFile(
      `${output}/physical-input.json`,
      JSON.stringify(await evaluate("window.__glideWheelRecording"), null, 2),
    );
    await screenshot("physical-input");
    console.log("Physical wheel recording saved.");
  } else {
    phase = "pixel-line-reverse-inertia";
    assert.equal((await wheel(3, 0, 1)).position, 2);
    assert.equal((await wheel(240)).position, 5);
    assert.equal((await wheel(30)).position, 5);
    assert.equal((await wheel(-40)).position, 5);
    assert.equal((await wheel(-40)).position, 4);
    assert.equal((await wheel(0, 39)).position, 4);
    assert.equal((await wheel(0, 41)).position, 5);
    assert.equal((await wheel(240, 0, 0, { ctrlKey: true })).position, 5);
    assert.equal((await state()).mainAnimations, 0);
    await delay(500);
    const settled = await state();
    assert.ok(
      Math.abs(
        settled.selected.x +
          settled.selected.width / 2 -
          settled.canvas.x -
          settled.canvas.width / 2,
      ) < 0.1,
    );
    results.push({ phase, state: settled });
    await screenshot("wide-wheel");
    phase = "native-cdp-wheel";
    const point = await evaluate(
      `(() => {const r=(${filmstripBounds})(document.querySelector('.glide-filmstrip-item[aria-current]'));return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
    );
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...point,
      deltaX: 0,
      deltaY: 100,
    });
    await waitFor(
      "Number(document.querySelector('.glide-counter-current')?.textContent)===6",
    );
    results.push({
      phase,
      state: await state(),
      evidence: "CDP input, not physical hardware",
    });
    phase = "native-gap-wheel";
    const gapPoint = await evaluate(`(() => {
      const nodes=[...document.querySelectorAll('.glide-filmstrip-item')];
      const selected=nodes.findIndex(node=>node.hasAttribute('aria-current'));
      const a=(${filmstripBounds})(nodes[selected]);
      const b=(${filmstripBounds})(nodes[selected+1]);
      const x=(a.right+b.left)/2;
      const y=b.top+b.height/2;
      return {x,y,hit:document.elementFromPoint(x,y)?.className};
    })()`);
    assert.equal(gapPoint.hit, "glide-filmstrip");
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: gapPoint.x,
      y: gapPoint.y,
      deltaX: 0,
      deltaY: 100,
    });
    await waitFor(
      "Number(document.querySelector('.glide-counter-current')?.textContent)===7",
    );
    results.push({ phase, point: gapPoint, state: await state() });
    phase = "wrap-direct";
    const total = (await state()).total;
    await jump(total);
    assert.equal((await wheel(80)).position, 1);
    assert.equal((await state()).filmAnimations, 0);
    assert.equal((await wheel(-80)).position, total);
    assert.equal((await state()).filmAnimations, 0);
    results.push({ phase, state: await state() });
    phase = "narrow-wheel-cleanup";
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1023,
      height: 600,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(200);
    assert.equal(
      await evaluate("document.querySelector('.glide-filmstrip').hidden"),
      true,
    );
    await screenshot("narrow-drawer-hidden");
    await evaluate(
      "document.querySelector('.glide-information-close').click()",
    );
    await waitFor("!document.querySelector('.glide-filmstrip').hidden");
    assert.equal((await wheel(240)).position, 3);
    await delay(450);
    await screenshot("narrow-wheel");
    results.push({ phase, state: await state() });
    await evaluate("document.querySelector('.glide-close-btn').click()");
    await waitFor(
      "!document.querySelector('.glide-image-viewer') && !history.state?.__glideImageViewer",
    );
    assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
    await writeFile(
      `${output}/report.json`,
      JSON.stringify(
        { browser: browser.Browser, results, exceptions },
        null,
        2,
      ),
    );
    console.log(`Wheel smoke passed: ${results.length} scenarios.`);
  }
} catch (error) {
  await screenshot("failure").catch(() => {});
  await writeFile(
    `${output}/failure.json`,
    JSON.stringify(
      {
        phase,
        error: String(error),
        state: await state().catch(() => null),
        results,
        exceptions,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await send("Target.closeTarget", { targetId: target.id }).catch(() => {});
  socket.close();
}
