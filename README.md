# Glide Image Viewer

**English** · [简体中文](README.zh-CN.md)

> [!NOTE]
> Glide Image Viewer is still in development. Features and controls may change at any time. Some performance issues remain, so you may notice lag on less powerful devices.

Glide Image Viewer is a [Stash](https://github.com/stashapp/stash) plugin that replaces the default image viewer on desktop and mobile. Click or tap the image’s preview button as usual to open it on the current page. The filmstrip below shows nearby images. Browse across pages with your filters and sort order intact, then close the viewer to return to your list.

![Desktop viewer with a thumbnail filmstrip](screenshots/desktop.png)

## Features

- **Smooth, responsive animations.** Swipe between images, pinch to zoom, or drag to explore details. The image follows your fingers much like it does in your phone’s built-in gallery app.
- **Zoom and rotate.** Fit the whole image on screen, fill the width or height, or view it at its original size. Lock the zoom to compare several images at the same percentage.
- **Image details.** Open the information panel to see tags, performers, studio, and date. Ratings and O Count changes are saved to Stash.
- **Slideshows and video.** Choose how long each image stays on screen and watch in fullscreen. You can also play videos saved as images in Stash.

![Desktop information panel](screenshots/desktop-information.png)

![Desktop menu with slideshow settings](screenshots/desktop-menu.png)

| Mobile viewer | Mobile information panel |
| --- | --- |
| ![Browsing images on mobile](screenshots/mobile.png) | ![Image details on mobile](screenshots/mobile-information.png) |

## Installation

### Install from a plugin source (recommended)

1. In Stash, go to **Settings** → **Plugins**.
2. Click **Add source** and enter the following details.
   - **Name** — `esumaka plugin repo`
   - **Source URL** — `https://esumaka.github.io/stash-plugin-repo/main/index.yml`
3. Click **Confirm** to add the source.
4. Select `Glide Image Viewer` under **Available Plugins** and click **Install**.
5. Refresh the Stash page to activate the plugin.

### Manual installation

1. Open the repository's [latest release page](https://github.com/esumaka/glide-image-viewer/releases/latest) and download the plugin ZIP from **Assets**.
2. Extract the ZIP into the `plugins/` folder in your Stash directory.
3. In Stash, go to **Settings** → **Plugins** and click **Reload plugins**.
4. Refresh the Stash page to activate the plugin.

## Using the viewer

| Task | How to do it |
| --- | --- |
| Open an image | On the **Images** page, click or tap the image’s preview button. On the **Galleries** page, click or tap the preview button on a gallery card. You can also open an image from a gallery detail page, or click a preview button in the image or gallery lists on performer, studio, or tag pages. |
| Jump to an image | Click or tap the image counter, enter a number, and confirm. Enter `50` to see the 50th image in the current results. |
| Download the current file | Open the viewer menu and choose **Download**. |

### Touch gestures

| On the image | What happens |
| --- | --- |
| Tap once | Hide or show the controls. On mobile, tapping the image while the information panel is open closes the panel first. |
| Double-tap a detail | Zoom in around that spot. If you’ve already changed the zoom, double-tap to return to the starting size and center the image. |
| Spread two fingers or pinch them together | Spread to zoom in and pinch to zoom out. Move both fingers together to reposition the image as you zoom. |
| Drag with one finger | Move around a zoomed image. Flick and lift your finger to let it glide a little farther. |
| Swipe left or right | Swipe left for the next image or right for the previous one. |
| Swipe up | Open the information panel. On mobile, drag the handle at the top of the panel down to dismiss it. |
| Swipe down | Close the viewer and return to Stash. |

### Mouse controls

| On the image | What happens |
| --- | --- |
| Click once | Hide or show the controls. |
| Scroll the wheel | Point at a detail and scroll up to zoom in or down to zoom out. |
| Double-click | Zoom in at the pointer or return to the starting size if you’ve already changed the zoom. |
| Drag with the left button held down | Move around a zoomed image. |

### Using the filmstrip

| On the filmstrip | What happens |
| --- | --- |
| Click or tap a thumbnail | Open that image. The strip follows the order of your results and centers the current image. |
| Drag or flick with one finger | Drag left to go forward or right to go back. Flick to scroll quickly, then touch the strip to stop. |
| Scroll the mouse wheel | Scroll down for the next image or up for the previous one. Scrolling past either end wraps around to the other end. |
| Scroll on a trackpad | Scroll vertically as with a mouse wheel, or scroll horizontally to browse images. |

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| <kbd>←</kbd> / <kbd>→</kbd> | Previous / next image |
| <kbd>I</kbd> | Show or hide the information panel |
| <kbd>Space</kbd> | Start or stop the slideshow |
| <kbd>F</kbd> | Enter or exit fullscreen |
| <kbd>Esc</kbd> | Exit fullscreen first, then press again to close the viewer |

## Building from source

Building from source requires **Node.js 24** and **pnpm 11**.

1. Download and extract the repository ZIP or clone the repository. Run these commands from the project root.

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   ```

2. Open the Stash plugins directory and create a `glide-image-viewer` folder. Copy all three files from `dist/` into it.

   ```text
   plugins/
   └── glide-image-viewer/
       ├── glide-image-viewer.yml
       ├── main.js
       └── style.css
   ```

3. In Stash, go to **Settings → Plugins**, select **Reload plugins**, then refresh your browser tab.

## Reporting issues

When opening a GitHub issue, include your Stash and plugin versions, browser, operating system, and steps to reproduce the problem. Mention which page you opened the image from and what you expected to happen.
