import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { filmstripBounds } from "./filmstrip-bounds.mjs";

assert.ok(
  process.stdin.isTTY,
  "Physical touch recording requires an interactive terminal.",
);
const cdp = process.env.STASH_CDP_URL;
const output = process.env.STASH_SMOKE_OUTPUT;
assert.ok(cdp && output, "Set the CDP URL and evidence directory explicitly.");
await mkdir(output, { recursive: true });
const targets = await (await fetch(`${cdp}/json/list`)).json();
const target = process.env.STASH_TOUCH_TARGET
  ? targets.find((item) => item.id === process.env.STASH_TOUCH_TARGET)
  : targets.find(
      (item) => item.type === "page" && /\/images(?:\?|$)/.test(item.url),
    );
assert.ok(
  target,
  "Open the real viewer in the intended browser before recording.",
);
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
let sequence = 0;
const pending = new Map();
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) return;
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(JSON.stringify(message.error)));
  else request.resolve(message.result);
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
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
async function screenshot(name) {
  const result = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile(`${output}/${name}.png`, Buffer.from(result.data, "base64"));
}
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')].getSession()";
try {
  await send("Runtime.enable");
  const ready = await evaluate(
    `(() => {const session=${session};const s=session?.getSnapshot();const nav=document.querySelector('.glide-filmstrip');if(!s?.filmstrip.visible||!nav||nav.getBoundingClientRect().width<=0)throw new Error('The real filmstrip must be visible before recording.');return {url:location.href,userAgent:navigator.userAgent,maxTouchPoints:navigator.maxTouchPoints,viewport:{width:innerWidth,height:innerHeight},position:s.position,total:s.totalCount};})()`,
  );
  await evaluate(`(() => {
    if(window.__glidePhysicalTouch)throw new Error('A touch recording is already active.');
    const state={events:[],frames:[],controller:new AbortController(),frame:0};
    window.__glidePhysicalTouch=state;
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])document.addEventListener(type,event=>{
      if(!event.target.closest?.('.glide-image-viewer'))return;
      const s=${session}?.getSnapshot();
      const item={time:performance.now(),type,trusted:event.isTrusted,pointerType:event.pointerType,pointerId:event.pointerId,x:event.clientX,y:event.clientY,primary:event.isPrimary,filmstrip:!!event.target.closest?.('.glide-filmstrip'),before:s?.position,paused:s?.media.originalsPaused};state.events.push(item);
      requestAnimationFrame(()=>{item.after=${session}?.getSnapshot().position;item.consumed=event.defaultPrevented;});
    },{capture:true,passive:true,signal:state.controller.signal});
    const frame=()=>{const s=${session}?.getSnapshot();const selected=document.querySelector('.glide-filmstrip-item[aria-current]');const canvas=document.querySelector('.glide-main-canvas');if(s&&selected&&canvas){const r=(${filmstripBounds})(selected),c=canvas.getBoundingClientRect();state.frames.push({time:performance.now(),position:s.position,paused:s.media.originalsPaused,x:r.x,y:r.y,width:r.width,height:r.height,error:r.x+r.width/2-c.x-c.width/2,animations:document.getAnimations().filter(a=>a.effect?.target?.closest?.('.glide-filmstrip')).length});}state.frame=requestAnimationFrame(frame);};state.frame=requestAnimationFrame(frame);
  })()`);
  await writeFile(
    `${output}/ready.json`,
    JSON.stringify({ target: target.id, ...ready }, null, 2),
  );
  await screenshot("ready");
  console.log(
    `Physical touch recording ready on target ${target.id}; press Enter after the person finishes.`,
  );
  await new Promise((resolve) => process.stdin.once("data", resolve));
  process.stdin.pause();
  const recording = await evaluate(
    "(() => {const state=window.__glidePhysicalTouch;state.controller.abort();cancelAnimationFrame(state.frame);const result={events:state.events,frames:state.frames};delete window.__glidePhysicalTouch;return result;})()",
  );
  await writeFile(
    `${output}/physical-input.json`,
    JSON.stringify(recording.events, null, 2),
  );
  await writeFile(
    `${output}/physical-frames.json`,
    JSON.stringify(recording.frames, null, 2),
  );
  await screenshot("finished");
  console.log(
    JSON.stringify({
      events: recording.events.length,
      trustedTouchEvents: recording.events.filter(
        (event) => event.trusted && event.pointerType === "touch",
      ).length,
      frames: recording.frames.length,
    }),
  );
} finally {
  try {
    await evaluate(
      "if(window.__glidePhysicalTouch){window.__glidePhysicalTouch.controller.abort();cancelAnimationFrame(window.__glidePhysicalTouch.frame);delete window.__glidePhysicalTouch}",
    );
  } catch {
    /* The physical browser may have disconnected. */
  }
  socket.close();
}
