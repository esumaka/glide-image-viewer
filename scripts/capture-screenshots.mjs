import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { delay, launchChrome } from "./screenshots-chrome.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "screenshots");
const session =
  "PluginApi[Symbol.for('glide-image-viewer.installation')]?.getSession()";
const scenarios = [
  { key: "desktop", device: "desktop", file: "desktop.png" },
  {
    key: "desktopInformation",
    device: "desktop",
    information: true,
    file: "desktop-information.png",
  },
  {
    key: "desktopMenu",
    device: "desktop",
    menu: true,
    file: "desktop-menu.png",
  },
  { key: "mobile", device: "mobile", file: "mobile.png" },
  {
    key: "mobileInformation",
    device: "mobile",
    information: true,
    file: "mobile-information.png",
  },
];

function integer(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new Error(
      `${label} must be an integer between ${minimum} and ${maximum}.`,
    );
}

async function configuration() {
  const { values } = parseArgs({
    options: {
      config: { type: "string" },
      port: { type: "string" },
      chrome: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: pnpm capture:screenshots [--config path.json] [--port 9990] [--chrome path/to/chrome]",
    );
    console.log(
      "Configure viewports and one-based image positions in screenshots.config.json.",
    );
    console.log(
      "Use --list to list gallery image positions without launching Chrome.",
    );
    return null;
  }
  const configPath = values.config
    ? resolve(values.config)
    : join(root, "screenshots.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.port = values.port === undefined ? config.port : Number(values.port);
  integer(config.port, 1, 65535, "port");
  for (const device of ["desktop", "mobile"])
    for (const dimension of ["width", "height"])
      integer(config[device]?.[dimension], 320, 8192, `${device}.${dimension}`);
  for (const scene of scenarios)
    integer(config.scenes?.[scene.key], 1, 100000, `scenes.${scene.key}`);
  integer(config.timeoutMs, 1000, 300000, "timeoutMs");
  integer(config.settleMs, 0, 10000, "settleMs");
  if (typeof config.galleryFolder !== "string" || !config.galleryFolder.trim())
    throw new Error("galleryFolder must be a non-empty folder name.");
  if (config.galleryId != null && !/^[1-9]\d*$/.test(String(config.galleryId)))
    throw new Error("galleryId must be a positive ID or null.");
  return {
    ...config,
    chrome: values.chrome,
    listImages: values.list,
  };
}

async function graphql(config, query, variables = {}) {
  const response = await fetch(`http://127.0.0.1:${config.port}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) throw new Error(`Stash returned HTTP ${response.status}.`);
  const result = await response.json();
  if (result.errors) throw new Error(JSON.stringify(result.errors));
  return result.data;
}

async function collection(config) {
  const data = await graphql(
    config,
    `query {
    configuration { interface { language } }
    findGalleries(filter:{per_page:-1}) { galleries { id title folder { path } } }
  }`,
  );
  const language = data.configuration.interface.language;
  if (language && !language.startsWith("en"))
    throw new Error(
      `Stash uses ${language}. Set its interface language to English before capturing screenshots.`,
    );
  const galleries = data.findGalleries.galleries.filter((gallery) =>
    config.galleryId != null
      ? gallery.id === String(config.galleryId)
      : gallery.folder?.path
          .replaceAll("\\", "/")
          .replace(/\/$/, "")
          .split("/")
          .at(-1) === config.galleryFolder,
  );
  if (galleries.length !== 1)
    throw new Error(
      `Expected one matching gallery (${config.galleryId ?? config.galleryFolder}); found ${galleries.length}.`,
    );
  const gallery = galleries[0];
  const result = await graphql(
    config,
    `query($ids:[ID!]!) {
    findImages(image_filter:{galleries:{value:$ids,modifier:INCLUDES}},filter:{per_page:-1,sort:"path",direction:ASC}) {
      images { id title visual_files { ... on ImageFile { path } } }
    }
  }`,
    { ids: [gallery.id] },
  );
  const images = result.findImages.images;
  for (const scene of scenarios)
    if (config.scenes[scene.key] > images.length)
      throw new Error(
        `${scene.key} requests image ${config.scenes[scene.key]}, but the gallery has ${images.length} images.`,
      );
  return { gallery, images };
}

async function point(page, selector) {
  return page.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node || node.disabled) throw new Error('Control unavailable: ' + ${JSON.stringify(selector)});
    node.scrollIntoView({block:'center', inline:'nearest'});
    const r = node.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!r.width || !r.height || !node.contains(document.elementFromPoint(x,y)))
      throw new Error('Control obscured: ' + ${JSON.stringify(selector)});
    return {x,y};
  })()`);
}

async function click(page, selector, mobile) {
  const position = await point(page, selector);
  if (mobile) {
    await page.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [position],
    });
    await page.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  } else {
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...position,
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      ...position,
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      ...position,
    });
  }
}

async function capture(browser, config, library, scene) {
  console.log(`Preparing ${scene.key} from gallery ${library.gallery.title}`);
  const page = await browser.page();
  const viewport = config[scene.device];
  const mobile = scene.device === "mobile";
  const position = config.scenes[scene.key];
  const image = library.images[position - 1];
  try {
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Emulation.setDeviceMetricsOverride", {
      ...viewport,
      deviceScaleFactor: 1,
      mobile,
    });
    await page.send("Emulation.setTouchEmulationEnabled", {
      enabled: mobile,
      maxTouchPoints: mobile ? 5 : 1,
    });
    if (mobile) {
      const version = browser.version.split("/").at(-1);
      await page.send("Emulation.setUserAgentOverride", {
        userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
        platform: "Android",
        acceptLanguage: "en-US,en;q=0.9",
      });
    }
    const query = new URLSearchParams({
      sortby: "path",
      sortdir: "asc",
      perPage: "120",
      p: String(Math.ceil(position / 120)),
      disp: "0",
    });
    await page.send("Page.navigate", {
      url: `http://127.0.0.1:${config.port}/galleries/${library.gallery.id}?${query}`,
    });
    const card = `.image-card:has(a[href$="/images/${image.id}"])`;
    await page.waitFor(
      `typeof PluginApi !== 'undefined' && document.querySelector(${JSON.stringify(card)})`,
      "the requested image card and plugin",
    );
    // The host reveals the preview button on hover. Mobile uses its actual tap path.
    const cardPoint = await point(page, card);
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...cardPoint,
    });
    await delay(150);
    await click(page, `${card} .preview-button button`, mobile);
    await page.waitFor(
      `${session}?.getSnapshot().image?.id === ${JSON.stringify(image.id)}`,
      "the requested image in the viewer",
    );
    await page.waitFor(
      `${session}?.getSnapshot().media.display === 'original' && ${session}.getSnapshot().media.status === 'ready'`,
      "the full-resolution image",
    );
    if (scene.information) {
      await click(page, ".glide-information-toggle", mobile);
      await page.waitFor(
        `${session}?.getSnapshot().informationOpen && ${session}.getSnapshot().metadataStatus === 'ready'`,
        "the information panel and metadata",
      );
    }
    if (scene.menu) {
      await click(page, ".glide-menu-toggle", false);
      await page.waitFor(
        "document.querySelector('.glide-menu-panel')",
        "the options menu",
      );
      const submenu =
        '.glide-menu-group[data-submenu="slideshow"] > .glide-submenu-toggle';
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...(await point(page, submenu)),
      });
      await page.waitFor(
        `document.querySelector('.glide-menu-group[data-submenu="slideshow"].submenu-active .glide-submenu')`,
        "the Slideshow settings submenu",
      );
    } else {
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: 1,
        y: 1,
      });
    }
    await page.evaluate("document.fonts.ready.then(() => true)");
    await delay(config.settleMs);
    const state = await page.evaluate(`(() => {
      const s = ${session}.getSnapshot();
      return {imageId:s.image.id, title:s.image.title, position:s.position, total:s.totalCount,
        width:innerWidth,height:innerHeight,informationOpen:s.informationOpen,display:s.media.display,
        menuOpen:!!document.querySelector('.glide-menu-panel'),
        slideshowHovered:!!document.querySelector('.glide-menu-group[data-submenu="slideshow"] > button:hover')};
    })()`);
    if (
      state.width !== viewport.width ||
      state.height !== viewport.height ||
      state.position !== position ||
      state.informationOpen !== Boolean(scene.information) ||
      state.menuOpen !== Boolean(scene.menu) ||
      (scene.menu && !state.slideshowHovered)
    )
      throw new Error(`Unexpected scene state: ${JSON.stringify(state)}`);
    const result = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await writeFile(
      join(output, scene.file),
      Buffer.from(result.data, "base64"),
    );
    console.log(
      `Captured ${scene.file}: image ${position}, ${viewport.width}x${viewport.height}`,
    );
  } catch (error) {
    console.error(browser.diagnostics());
    const diagnostics = await page
      .evaluate(
        `({url:location.href,title:document.title,text:document.body?.innerText.slice(0,5000)})`,
      )
      .catch(() => null);
    console.error(`Scene ${scene.key} failed: ${error.message}`);
    await writeFile(
      join(root, ".tmp", "screenshots-error.json"),
      JSON.stringify(
        { scene: scene.key, error: error.message, diagnostics },
        null,
        2,
      ),
    );
    const screenshot = await page
      .send("Page.captureScreenshot", { format: "png" })
      .catch(() => null);
    if (screenshot)
      await writeFile(
        join(root, ".tmp", "screenshots-error.png"),
        Buffer.from(screenshot.data, "base64"),
      );
    throw error;
  } finally {
    await page.close();
  }
}

async function main() {
  const config = await configuration();
  if (!config) return;
  const library = await collection(config);
  if (config.listImages) {
    for (const [index, image] of library.images.entries())
      console.log(
        `${String(index + 1).padStart(3)}  ${image.title || image.visual_files[0]?.path || image.id}`,
      );
    return;
  }
  await mkdir(output, { recursive: true });
  const browser = await launchChrome({
    executable: config.chrome,
    profileRoot: join(root, ".tmp"),
    timeoutMs: config.timeoutMs,
  });
  try {
    for (const scene of scenarios)
      await capture(browser, config, library, scene);
    console.log(`Saved five screenshots to ${output}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`Screenshot capture failed: ${error.message}`);
  process.exitCode = 1;
});
