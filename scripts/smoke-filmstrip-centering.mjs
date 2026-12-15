import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import { rollup } from "rollup";
import { compile } from "sass";
import ts from "typescript";
import { launchChrome } from "./screenshots-chrome.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const { values } = parseArgs({ options: { browser: { type: "string" } } });
const entry = join(root, "filmstrip-centering-fixture.js").replaceAll(
  "\\",
  "/",
);
// Exercise the production controller, DOM renderer and native wheel binding.
const fixture = `
import { createViewerController } from './src/viewer/session';
import { createBrowserFilmstripDisplay } from './src/host/browser/filmstrip';
import { bindFilmstripInput } from './src/host/browser/filmstrip-input';

window.setupFilmstrip = (width, focused, reducedMotion = false) => {
  const session = createViewerController({
    acquire: () => () => {},
    viewport: () => ({ width, height: 693 }),
    motion: {
      now: () => performance.now(),
      requestFrame: callback => requestAnimationFrame(callback),
      cancelFrame: id => cancelAnimationFrame(id),
      reducedMotion: () => reducedMotion,
    },
  }).open({
    listId: 'centering', generation: 1, kind: 'images', totalCount: 200,
    variables: { filter: { page: 1, per_page: 200 }, image_filter: {} },
    images: Array.from({ length: 200 }, (_, i) => ({
      id: String(i + 1), paths: {},
      visual_files: [{ width: [1600, 600, 900][i % 3], height: 900 }],
    })),
  }, '100').session;
  if (!session) throw new Error('Session did not open');
  session.dispatch({ type: 'measure-canvas', width, height: 693, source: 'layout' });
  const geometry = session.getSnapshot().filmstrip;
  document.body.innerHTML = '<div class="glide-image-viewer"><div class="glide-viewer-main-area"><nav class="glide-filmstrip"><div class="glide-filmstrip-track"></div></nav></div></div>';
  const surface = document.querySelector('.glide-filmstrip');
  const track = document.querySelector('.glide-filmstrip-track');
  surface.style.height = (geometry.height + geometry.lift) + 'px';
  surface.style.bottom = geometry.bottom + 'px';
  surface.style.setProperty('--glide-filmstrip-height', geometry.height + 'px');
  const browser = createBrowserFilmstripDisplay();
  browser.track(track);
  const detach = session.attachFilmstripDisplay(browser.display);
  const unbind = bindFilmstripInput(surface, session);
  const update = () => browser.update(session.getSnapshot().filmstrip.items.map(item => ({
    position: item.position, label: String(item.position), title: '',
    selected: item.position === session.getSnapshot().position,
    url: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
  })), position => session.dispatch({ type: 'select-filmstrip', position, source: 'filmstrip' }));
  const unsubscribe = session.subscribe(update);
  update();
  if (focused) {
    const selected = track.querySelector('[aria-current]');
    selected.focus();
    if (document.activeElement !== selected) throw new Error('Thumbnail did not receive focus');
  }
  return {
    wheel(deltaY) {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
      surface.dispatchEvent(event);
      if (!event.defaultPrevented) throw new Error('Wheel input was not consumed');
    },
    measure() {
      const snapshot = session.getSnapshot();
      const node = track.querySelector('[aria-current]');
      const outer = node.getBoundingClientRect();
      const inner = node.querySelector('.glide-filmstrip-window').getBoundingClientRect();
      const left = Math.max(outer.left, inner.left);
      const right = Math.min(outer.right, inner.right);
      const canvas = document.querySelector('.glide-viewer-main-area').getBoundingClientRect();
      return {
        position: snapshot.position,
        error: (left + right) / 2 - canvas.x - canvas.width / 2,
        scrollLeft: surface.scrollLeft,
        canvasScrollLeft: document.querySelector('.glide-viewer-main-area').scrollLeft,
      };
    },
    dispose() {
      unsubscribe(); unbind(); detach(); session.close('unmount'); browser.track(null);
    },
  };
};`;

const bundle = await rollup({
  input: entry,
  plugins: [
    {
      name: "filmstrip-fixture",
      resolveId: (id) => (id === entry ? entry : null),
      load: (id) => (id === entry ? fixture : null),
      transform(code, id) {
        if (!id.endsWith(".ts")) return null;
        return {
          code: ts.transpileModule(code, {
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ESNext,
            },
          }).outputText,
          map: null,
        };
      },
    },
    nodeResolve({ extensions: [".ts", ".js"] }),
  ],
});
const { output } = await bundle.generate({ format: "iife" });
await bundle.close();
const css = compile(join(root, "src/style.scss")).css;
const browser = await launchChrome({
  executable: values.browser,
  profileRoot: join(root, ".tmp/filmstrip-centering"),
  timeoutMs: 30000,
});
try {
  const page = await browser.page();
  await page.send("Page.enable");
  const frame = await page.send("Page.getFrameTree");
  await page.send("Page.setDocumentContent", {
    frameId: frame.frameTree.frame.id,
    html: "<html><head></head><body></body></html>",
  });
  await page.evaluate(
    `document.head.appendChild(Object.assign(document.createElement('style'), {textContent:${JSON.stringify(css)}})); true`,
  );
  await page.evaluate(output[0].code);
  for (const scenario of [
    { width: 1370, focused: true, direction: -1 },
    { width: 1370, focused: true, direction: 1 },
    { width: 1370, focused: false, direction: -1 },
    { width: 1370, focused: true, direction: -1, reducedMotion: true },
    { width: 390, focused: true, direction: -1 },
  ]) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: scenario.width,
      height: 693,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const result = await page.evaluate(`(async () => {
      const scenario = ${JSON.stringify(scenario)};
      const run = setupFilmstrip(scenario.width, scenario.focused, scenario.reducedMotion);
      const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
      try {
        for (let step = 0; step < 16; step++) {
          run.wheel(scenario.direction * 80);
          await delay(80);
        }
        await delay(450);
        return run.measure();
      } finally { run.dispose(); }
    })()`);
    const evidence = JSON.stringify({ scenario, result });
    assert.equal(result.position, 100 + scenario.direction * 16, evidence);
    assert.equal(result.scrollLeft, 0, evidence);
    assert.equal(result.canvasScrollLeft, 0, evidence);
    assert.ok(Math.abs(result.error) < 0.1, evidence);
    console.log(`Passed ${evidence}`);
  }
  console.log(`Filmstrip centering passed in ${browser.version}`);
} finally {
  await browser.close();
}
