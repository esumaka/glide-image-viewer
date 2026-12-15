import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export const delay = (milliseconds) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

async function findChrome(executable) {
  const candidates = executable
    ? [executable]
    : [
        process.env.CHROME_PATH,
        process.env.PROGRAMFILES &&
          join(
            process.env.PROGRAMFILES,
            "Google/Chrome/Application/chrome.exe",
          ),
        process.env["PROGRAMFILES(X86)"] &&
          join(
            process.env["PROGRAMFILES(X86)"],
            "Google/Chrome/Application/chrome.exe",
          ),
        process.env.LOCALAPPDATA &&
          join(
            process.env.LOCALAPPDATA,
            "Google/Chrome/Application/chrome.exe",
          ),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
      ];
  for (const candidate of candidates.filter(Boolean)) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next standard Chrome installation path.
    }
  }
  throw new Error(
    "Google Chrome was not found. Set CHROME_PATH or use --chrome.",
  );
}

function connect(url, timeoutMs) {
  return new Promise((resolveConnection, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let nextId = 0;
    let opened = false;
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Timed out connecting to Chrome."));
    }, timeoutMs);
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Chrome DevTools connection failed."));
    });
    socket.addEventListener("close", () => {
      clearTimeout(timer);
      if (!opened)
        reject(new Error("Chrome closed before DevTools connected."));
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Chrome DevTools connection closed."));
      }
      pending.clear();
    });
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    });
    socket.addEventListener("open", () => {
      opened = true;
      clearTimeout(timer);
      resolveConnection({
        close: () => socket.close(),
        send(method, params = {}, commandTimeout = timeoutMs) {
          return new Promise((resolveCommand, rejectCommand) => {
            if (socket.readyState !== WebSocket.OPEN) {
              rejectCommand(
                new Error("Chrome DevTools connection is not open."),
              );
              return;
            }
            const id = ++nextId;
            const commandTimer = setTimeout(() => {
              pending.delete(id);
              rejectCommand(new Error(`Chrome command timed out: ${method}`));
            }, commandTimeout);
            pending.set(id, {
              resolve: resolveCommand,
              reject: rejectCommand,
              timer: commandTimer,
            });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
      });
    });
  });
}

export async function launchChrome({ executable, profileRoot, timeoutMs }) {
  const chromePath = await findChrome(executable);
  const root = resolve(profileRoot);
  await mkdir(root, { recursive: true });
  const profile = await mkdtemp(join(root, "screenshots-chrome-"));
  const child = spawn(
    chromePath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-features=Translate",
      "--hide-scrollbars",
      "--lang=en-US",
      "about:blank",
    ],
    { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  let launchError;
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  child.on("error", (error) => {
    launchError = error;
  });
  let browser;
  const pages = new Set();
  async function close() {
    for (const page of pages) page.close();
    if (browser) {
      await browser.send("Browser.close", {}, 3000).catch(() => {});
      browser.close();
    }
    for (let attempt = 0; child.exitCode === null && attempt < 30; attempt++)
      await delay(100);
    if (child.exitCode === null && !launchError) child.kill();
    // Only remove the unique profile created inside this script's profile root.
    if (
      dirname(profile) !== root ||
      !basename(profile).startsWith("screenshots-chrome-")
    )
      throw new Error("Refusing to remove an unexpected Chrome profile path.");
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }
  try {
    const deadline = Date.now() + timeoutMs;
    let port;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (child.exitCode !== null)
        throw new Error(`Chrome exited before startup. ${stderr}`);
      try {
        const contents = await readFile(
          join(profile, "DevToolsActivePort"),
          "utf8",
        );
        port = Number(contents.split("\n")[0]);
        if (port) break;
      } catch {
        // Chrome writes DevToolsActivePort after the browser has started.
      }
      await delay(100);
    }
    if (!port) throw new Error(`Chrome did not start in time. ${stderr}`);
    const endpoint = `http://127.0.0.1:${port}`;
    const version = await (
      await fetch(`${endpoint}/json/version`, {
        signal: AbortSignal.timeout(timeoutMs),
      })
    ).json();
    browser = await connect(version.webSocketDebuggerUrl, timeoutMs);
    return {
      version: version.Browser,
      executable: chromePath,
      diagnostics: () => stderr,
      close,
      async page() {
        const { browserContextId } = await browser.send(
          "Target.createBrowserContext",
        );
        const { targetId } = await browser.send("Target.createTarget", {
          url: "about:blank",
          browserContextId,
        });
        const targets = await (
          await fetch(`${endpoint}/json/list`, {
            signal: AbortSignal.timeout(timeoutMs),
          })
        ).json();
        const target = targets.find((entry) => entry.id === targetId);
        if (!target)
          throw new Error("Chrome did not expose the screenshot page.");
        const connection = await connect(
          target.webSocketDebuggerUrl,
          timeoutMs,
        );
        pages.add(connection);
        return {
          send: connection.send,
          async evaluate(expression) {
            const result = await connection.send("Runtime.evaluate", {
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
          },
          async waitFor(expression, label) {
            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
              const result = await this.evaluate(`Boolean(${expression})`);
              if (result) return;
              await delay(100);
            }
            throw new Error(`Timed out waiting for ${label}.`);
          },
          async close() {
            await browser
              .send("Target.closeTarget", { targetId }, 5000)
              .catch(() => {});
            connection.close();
            pages.delete(connection);
            await browser
              .send(
                "Target.disposeBrowserContext",
                {
                  browserContextId,
                },
                5000,
              )
              .catch(() => {});
          },
        };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
