import IconArrowUpRight from "@tabler/icons-react/dist/esm/icons/IconArrowUpRight.mjs";
import IconChevronDown from "@tabler/icons-react/dist/esm/icons/IconChevronDown.mjs";
import IconChevronUp from "@tabler/icons-react/dist/esm/icons/IconChevronUp.mjs";
import type * as ReactRuntime from "react";
import { messagesFor } from "./messages";

let segmenter: Intl.Segmenter | undefined;

function characters(text: string) {
  if (typeof Intl.Segmenter !== "function") return Array.from(text);
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

// Keep the final character, any ellipsis and the icon together on the last line.
function tail(text: string) {
  const ellipsis = text.endsWith("...") ? "..." : "";
  const parts = characters(ellipsis ? text.slice(0, -3) : text);
  return {
    leading: parts.slice(0, -1).join(""),
    trailing: (parts.at(-1) ?? "") + ellipsis,
  };
}

function truncate(
  text: string,
  compact: boolean,
  fits: (value: string) => boolean,
) {
  if (fits(text)) return text;
  const parts = characters(text);
  const candidate = (count: number) => {
    if (!compact) return `${parts.slice(0, count).join("").trimEnd()}...`;
    const end = Math.floor(count / 2);
    return `${parts.slice(0, count - end).join("")}...${end ? parts.slice(-end).join("") : ""}`;
  };
  let low = 0,
    high = Math.max(0, parts.length - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(candidate(middle))) low = middle;
    else high = middle - 1;
  }
  return candidate(low);
}

export function createInformationText(React: typeof ReactRuntime) {
  function PanelTitle({
    text,
    active,
  }: {
    readonly text: string;
    readonly active: boolean;
  }) {
    const label = React.useRef<HTMLSpanElement>(null);
    const probe = React.useRef<HTMLSpanElement>(null);
    const width = React.useRef(0);
    const fitted = React.useRef(new Map<string, string>());
    const [result, setResult] = React.useState({ text: "", value: "..." });
    React.useEffect(() => {
      // Fonts may finish loading while the panel is inactive.
      fitted.current.clear();
    }, [active]);
    React.useEffect(() => {
      const node = label.current;
      const measuring = probe.current;
      if (!active || !node || !measuring) return;
      let frame: number | undefined;
      let measured = false;
      const compactQuery = window.matchMedia?.("(max-width: 1023px)");
      const normalized = text.replace(/\s+/g, " ").trim();
      let context: CanvasRenderingContext2D | null | undefined;
      // This absolute, contained copy never changes the visible title's layout.
      const copy = document.createElement("span");
      copy.style.display = "block";
      const leading = document.createTextNode("");
      const ending = document.createElement("span");
      ending.className = "glide-title-tail";
      const trailing = document.createTextNode("");
      const icon = node.querySelector("svg")?.cloneNode(true);
      ending.append(trailing);
      if (icon) ending.append(icon);
      copy.append(leading, ending);

      const measure = () => {
        frame = undefined;
        const available = width.current;
        if (available <= 0) return;
        measured = true;
        const style = getComputedStyle(node);
        const compact = compactQuery?.matches ?? window.innerWidth < 1024;
        const key = JSON.stringify([
          normalized,
          available,
          compact,
          style.font,
          style.fontFamily,
          style.fontSize,
          style.fontWeight,
          style.fontStyle,
          style.fontStretch,
          style.textTransform,
          style.lineHeight,
          style.letterSpacing,
          style.wordSpacing,
          style.fontKerning,
          style.fontFeatureSettings,
          style.fontVariationSettings,
          style.direction,
          style.wordBreak,
          style.overflowWrap,
        ]);
        const commit = (value: string) =>
          setResult((previous) =>
            previous.text === text && previous.value === value
              ? previous
              : { text, value },
          );
        const cached = fitted.current.get(key);
        if (cached !== undefined) {
          commit(cached);
          return;
        }
        // A definite contained box keeps candidate layout from resizing ancestors.
        measuring.style.width = `${available}px`;
        measuring.style.height = `${Number.parseFloat(style.lineHeight) * (compact ? 1 : 3)}px`;
        measuring.replaceChildren(copy);
        if (compact && context === undefined)
          context = node.ownerDocument.createElement("canvas").getContext("2d");
        const lineHeight = Number.parseFloat(style.lineHeight);
        const fitsDOM = (value: string) => {
          const parts = tail(value);
          leading.data = parts.leading;
          trailing.data = parts.trailing;
          return (
            copy.scrollWidth <= available + 0.5 &&
            copy.getBoundingClientRect().height <=
              lineHeight * (compact ? 1 : 3) + 0.5
          );
        };
        let value: string;
        if (compact && context) {
          context.font =
            style.font ||
            `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          context.fontKerning = style.fontKerning as CanvasFontKerning;
          if ("letterSpacing" in context)
            context.letterSpacing = style.letterSpacing;
          if ("wordSpacing" in context) context.wordSpacing = style.wordSpacing;
          // The fixed icon is 14px wide with a 4px leading gap.
          const measureText = context.measureText.bind(context);
          value = truncate(
            normalized,
            true,
            (candidate) => measureText(candidate).width + 18 <= available,
          );
          // Browser text shaping can differ from Canvas (fallback fonts, ligatures).
          if (!fitsDOM(value)) value = truncate(normalized, true, fitsDOM);
        } else value = truncate(normalized, compact, fitsDOM);
        fitted.current.set(key, value);
        if (fitted.current.size > 64) {
          const oldest = fitted.current.keys().next().value;
          if (oldest !== undefined) fitted.current.delete(oldest);
        }
        commit(value);
      };
      const schedule = () => {
        frame ??= requestAnimationFrame(measure);
      };
      const observer =
        typeof ResizeObserver === "function"
          ? new ResizeObserver((entries) => {
              const available = entries[0]?.contentRect.width ?? 0;
              if (available === width.current && measured) return;
              width.current = available;
              // ResizeObserver runs after layout; read typography before writes.
              if (frame !== undefined) cancelAnimationFrame(frame);
              measure();
            })
          : undefined;
      observer?.observe(node);
      const resized = () => {
        if (!observer) width.current = node.getBoundingClientRect().width;
        schedule();
      };
      if (!observer) resized();

      compactQuery?.addEventListener("change", schedule);
      window.addEventListener("resize", resized);
      const fontsChanged = () => {
        fitted.current.clear();
        schedule();
      };
      document.fonts?.addEventListener("loadingdone", fontsChanged);
      return () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        observer?.disconnect();
        compactQuery?.removeEventListener("change", schedule);
        window.removeEventListener("resize", resized);
        document.fonts?.removeEventListener("loadingdone", fontsChanged);
      };
    }, [text, active]);
    // Commit text only after measurement; a one-line placeholder would collapse
    // the header between two multiline titles.
    const visible = tail(result.value);
    return (
      <span className="glide-title-label" ref={label}>
        <span className="glide-title-text">
          {visible.leading}
          <span className="glide-title-tail">
            {visible.trailing}
            <IconArrowUpRight size={14} aria-hidden="true" />
          </span>
        </span>
        <span className="glide-title-measure" ref={probe} aria-hidden="true" />
      </span>
    );
  }

  function Description({
    text,
    locale,
    active,
  }: {
    readonly text: string;
    readonly locale: string;
    readonly active: boolean;
  }) {
    const messages = messagesFor(locale).viewer.information;
    const element = React.useRef<HTMLDivElement>(null);
    const [expanded, setExpanded] = React.useState(false);
    const [overflow, setOverflow] = React.useState(false);
    React.useEffect(() => {
      const node = element.current;
      if (!active || !node) return;
      let frame: number | undefined;
      const measure = () => {
        frame = undefined;
        // scrollHeight includes the clamped text; expansion need not be toggled.
        const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
        setOverflow(node.scrollHeight > lineHeight * 3 + 1);
      };
      const schedule = () => {
        frame ??= requestAnimationFrame(measure);
      };
      let observedWidth = -1;
      const observer =
        typeof ResizeObserver === "function"
          ? new ResizeObserver((entries) => {
              const nextWidth = entries[0]?.contentRect.width ?? 0;
              if (nextWidth === observedWidth) return;
              observedWidth = nextWidth;
              if (frame !== undefined) cancelAnimationFrame(frame);
              measure();
            })
          : undefined;
      if (observer) observer.observe(node);
      else schedule();
      window.addEventListener("resize", schedule);
      document.fonts?.addEventListener("loadingdone", schedule);
      return () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        observer?.disconnect();
        window.removeEventListener("resize", schedule);
        document.fonts?.removeEventListener("loadingdone", schedule);
      };
    }, [text, active]);
    return (
      <div className="glide-description-block">
        <div
          ref={element}
          className={`glide-description${expanded ? " expanded" : ""}`}
        >
          {text}
        </div>
        {overflow ? (
          <button
            type="button"
            className="glide-expand-description"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? messages.showLess : messages.readMore}
            {expanded ? (
              <IconChevronUp size={11} />
            ) : (
              <IconChevronDown size={11} />
            )}
          </button>
        ) : null}
      </div>
    );
  }
  return {
    PanelTitle: React.memo(PanelTitle),
    Description: React.memo(Description),
  };
}
