import english from "./locales/en.json";
import simplified from "./locales/zh-CN.json";
import traditional from "./locales/zh-TW.json";

export function messagesFor(locale: string): typeof english {
  if (locale === "zh-CN") return simplified;
  if (locale === "zh-TW") return traditional;
  return english;
}
