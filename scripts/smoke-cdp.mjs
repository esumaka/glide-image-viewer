import { writeFile } from "node:fs/promises";

export const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export function createSmokeInput(
  send,
  evaluate,
  { checkObscured = false, includeVirtualKeyCodes = false } = {},
) {
  async function point(selector) {
    return evaluate(
      `(() => {const n=document.querySelector(${JSON.stringify(selector)});if(!n || n.disabled)throw new Error('Control unavailable: '+${JSON.stringify(selector)});const r=n.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;${checkObscured ? `if(!r.width||!r.height||!n.contains(document.elementFromPoint(x,y)))throw new Error('Control obscured: '+${JSON.stringify(selector)});` : ""}return {x,y}})()`,
    );
  }

  async function click(selector) {
    const position = await point(selector);
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...position,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      ...position,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      ...position,
    });
  }

  async function key(key, code = key, extra = {}) {
    const virtualKey = includeVirtualKeyCodes
      ? {
          Tab: 9,
          Enter: 13,
          Escape: 27,
          Space: 32,
          ArrowLeft: 37,
          ArrowUp: 38,
          ArrowRight: 39,
          ArrowDown: 40,
          KeyA: 65,
        }[code]
      : undefined;
    const identity = {
      key,
      code,
      ...(includeVirtualKeyCodes
        ? {
            windowsVirtualKeyCode: virtualKey,
            nativeVirtualKeyCode: virtualKey,
          }
        : {}),
      ...extra,
    };
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...identity,
      ...(includeVirtualKeyCodes && key === "Enter" ? { text: "\r" } : {}),
      ...(includeVirtualKeyCodes && key === " " ? { text: " " } : {}),
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...identity });
  }

  return { point, click, key };
}

export async function connectSmokeCdp(cdp, output) {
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
  async function waitFor(expression, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await delay(75);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }
  return {
    browser,
    target,
    socket,
    exceptions,
    mutations,
    send,
    evaluate,
    waitFor,
  };
}
