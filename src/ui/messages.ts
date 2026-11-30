const english = {
  viewer: "Image viewer",
  close: "Close",
  previous: "Previous image",
  next: "Next image",
  jump: "Jump to an image",
  go: "Go to image",
  position: "Browsing position",
  invalidPosition: "Enter a whole number from 1–{total}",
  listChanged: "The list has changed",
  wrapStart: "First image",
  wrapEnd: "Last image",
  empty: "No images match the current conditions",
  dataFailed: "Image data could not be loaded. Click to retry.",
  retrying: "Retrying…",
  loadingData: "Loading image data…",
  unavailable: "Image unavailable",
  loading: "Loading image…",
  thumbnailFailed: "Thumbnail loading failed. Click to retry.",
  originalFailed: "Original image loading failed. Click to retry.",
  mediaFailed: "Image loading failed. Click to retry.",
  noFile: "No file is available for this image",
  video: "Video",
  fallback:
    "The image viewer could not verify this list or the required host capabilities. Opening the Stash preview instead.",
};

const simplified: typeof english = {
  viewer: "图片浏览器",
  close: "关闭",
  previous: "上一张",
  next: "下一张",
  jump: "跳转到图片",
  go: "跳转至目标图片",
  position: "浏览序号",
  invalidPosition: "请输入 1–{total} 的整数",
  listChanged: "列表已变化",
  wrapStart: "已回到第一张",
  wrapEnd: "已回到最后一张",
  empty: "没有符合条件的图片",
  dataFailed: "图片数据加载失败，点击重试",
  retrying: "正在重试…",
  loadingData: "正在加载图片数据…",
  unavailable: "图片不可用",
  loading: "正在加载图片…",
  thumbnailFailed: "缩略图加载失败，点击重试",
  originalFailed: "原图加载失败，点击重试",
  mediaFailed: "图片加载失败，点击重试",
  noFile: "此图片没有可用文件",
  video: "视频",
  fallback:
    "图片浏览器无法确认此列表上下文或所需的宿主能力，已改用 Stash 原预览。",
};

const traditional: typeof english = {
  viewer: "圖片瀏覽器",
  close: "關閉",
  previous: "上一張",
  next: "下一張",
  jump: "跳至圖片",
  go: "跳至目標圖片",
  position: "瀏覽序號",
  invalidPosition: "請輸入 1–{total} 的整數",
  listChanged: "清單已變更",
  wrapStart: "已回到第一張",
  wrapEnd: "已回到最後一張",
  empty: "沒有符合條件的圖片",
  dataFailed: "圖片資料載入失敗，點擊重試",
  retrying: "正在重試…",
  loadingData: "正在載入圖片資料…",
  unavailable: "圖片無法使用",
  loading: "正在載入圖片…",
  thumbnailFailed: "縮圖載入失敗，點擊重試",
  originalFailed: "原圖載入失敗，點擊重試",
  mediaFailed: "圖片載入失敗，點擊重試",
  noFile: "此圖片沒有可用檔案",
  video: "影片",
  fallback:
    "圖片瀏覽器無法確認此清單內容或所需的宿主功能，已改用 Stash 原預覽。",
};

export function messagesFor(locale: string): typeof english {
  if (locale === "zh-CN") return simplified;
  if (locale === "zh-TW") return traditional;
  return english;
}
