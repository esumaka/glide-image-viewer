const english = {
  viewer: "Image viewer",
  close: "Close",
  unavailable: "Image unavailable",
  loading: "Loading image…",
  thumbnailFailed: "The thumbnail could not be loaded.",
  fallback:
    "The image viewer could not verify this list or the required host capabilities. Opening the Stash preview instead.",
};

const simplified: typeof english = {
  viewer: "图片浏览器",
  close: "关闭",
  unavailable: "图片不可用",
  loading: "正在加载图片…",
  thumbnailFailed: "缩略图加载失败。",
  fallback:
    "图片浏览器无法确认此列表上下文或所需的宿主能力，已改用 Stash 原预览。",
};

const traditional: typeof english = {
  viewer: "圖片瀏覽器",
  close: "關閉",
  unavailable: "圖片無法使用",
  loading: "正在載入圖片…",
  thumbnailFailed: "縮圖載入失敗。",
  fallback:
    "圖片瀏覽器無法確認此清單內容或所需的宿主功能，已改用 Stash 原預覽。",
};

export function messagesFor(locale: string): typeof english {
  if (locale === "zh-CN") return simplified;
  if (locale === "zh-TW") return traditional;
  return english;
}
