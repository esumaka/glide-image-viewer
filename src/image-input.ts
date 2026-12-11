import type { ImageMotionBoundary } from "./image-motion";
import type { ImagePose } from "./image-view";

export type ImageInput =
  | {
      readonly type: "wheel";
      readonly deltaY: number;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "pointerdown" | "pointermove" | "pointerup";
      readonly pointerId: number;
      readonly pointerType: "mouse" | "touch" | "pen";
      readonly x: number;
      readonly y: number;
      readonly button?: number;
    }
  | { readonly type: "pointercancel"; readonly pointerId: number }
  | { readonly type: "lostpointercapture"; readonly pointerId: number }
  | { readonly type: "consume" }
  | { readonly type: "interrupt" };

export function createImageInput(options: {
  readonly boundary?: ImageMotionBoundary;
  readonly wheel: (input: {
    deltaY: number;
    x: number;
    y: number;
  }) => "accepted" | "ignored" | "invalid";
  readonly doubleTap: (point: { x: number; y: number }) => void;
  readonly singleTap: () => void;
  readonly settle: () => void;
  readonly pose: () => ImagePose | null;
  readonly edges?: () => { previous: boolean; next: boolean; width: number };
  readonly information?: {
    eligible(): boolean;
    height(): number;
    begin(): void;
    move(delta: number, velocity: number): void;
    release(velocity: number): void;
    interrupt(): void;
  };
  readonly pullDown?: {
    busy(): boolean;
    height(): number;
    begin(): void;
    move(delta: number, velocity: number): void;
    release(velocity: number): void;
    interrupt(): void;
  };
  readonly swipe?: {
    busy(): boolean;
    begin(): void;
    move(delta: number, velocity: number): void;
    release(velocity: number): void;
    interrupt(): void;
  };
  readonly pinch: (
    from: ImagePose,
    zoom: number,
    anchor: { x: number; y: number },
    translation: { x: number; y: number },
  ) => void;
  readonly pan: (offset: { x: number; y: number }) => void;
  readonly present: () => void;
  readonly publish: () => void;
}) {
  type Point = { x: number; y: number };
  type Pointer = {
    id: number;
    type: "mouse" | "touch" | "pen";
    start: Point;
    latest: Point;
    offset: Point;
    dragging: false | "x" | "y" | "free";
    edges: { previous: boolean; next: boolean; width: number } | null;
    swiping: boolean;
    information: boolean;
    closing: boolean;
    verticalEligible: boolean;
    takeover: boolean;
    closeTakeover: boolean;
    swipeDirection: number;
  };
  let pointer: Pointer | null = null;
  let suppressActivation = false;
  let second: { id: number; latest: Point } | null = null;
  let pinch: { from: ImagePose; distance: number; anchor: Point } | null = null;
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const midpoint = (a: Point, b: Point) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  let inertiaGeneration = 0;
  let presentationGeneration = 0;
  let inertiaFrame: number | null = null;
  let frame: number | null = null;
  const present = () => {
    if (frame !== null) return;
    if (!options.boundary) {
      options.present();
      return;
    }
    const identity = ++presentationGeneration;
    frame = options.boundary.requestFrame(() => {
      if (identity !== presentationGeneration) return;
      frame = null;
      options.present();
    });
  };
  const flush = () => {
    if (frame === null) return;
    options.boundary?.cancelFrame(frame);
    presentationGeneration++;
    frame = null;
    options.present();
  };
  let tap: { x: number; y: number; time: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => options.boundary?.now() ?? performance.now();
  const clearTap = () => {
    clearTimeout(timer);
    timer = undefined;
    tap = null;
  };
  let samples: Array<{ x: number; y: number; time: number }> = [];
  const sample = (point: Point) => {
    const value = { ...point, time: now() };
    if (samples.at(-1)?.time === value.time)
      samples[samples.length - 1] = value;
    else samples.push(value);
    while (
      samples.length > 2 &&
      ((samples[0]?.time ?? 0) < value.time - 90 || samples.length > 16)
    )
      samples.shift();
  };
  const stopInertia = () => {
    inertiaGeneration++;
    if (inertiaFrame !== null) options.boundary?.cancelFrame(inertiaFrame);
    inertiaFrame = null;
  };
  const startInertia = () => {
    const first = samples[0];
    const last = samples.at(-1);
    const boundary = options.boundary;
    if (
      !boundary ||
      boundary.reducedMotion() ||
      !first ||
      !last ||
      last.time - first.time < 8 ||
      last.time - first.time > 90
    )
      return;
    let vx = (last.x - first.x) / ((last.time - first.time) / 1000);
    let vy = (last.y - first.y) / ((last.time - first.time) / 1000);
    let time = now();
    const identity = ++inertiaGeneration;
    const step = () => {
      if (identity !== inertiaGeneration) return;
      inertiaFrame = null;
      const elapsed = Math.max(0, (now() - time) / 1000);
      time = now();
      const decay = Math.exp(-3 * elapsed);
      const offset = options.pose()?.offset;
      if (!offset) return;
      const proposed = {
        x: offset.x + (vx * (1 - decay)) / 3,
        y: offset.y + (vy * (1 - decay)) / 3,
      };
      options.pan(proposed);
      const reached = options.pose()?.offset;
      vx = reached && Math.abs(reached.x - proposed.x) < 1e-6 ? vx * decay : 0;
      vy = reached && Math.abs(reached.y - proposed.y) < 1e-6 ? vy * decay : 0;
      options.present();
      if (Math.hypot(vx, vy) >= 2) inertiaFrame = boundary.requestFrame(step);
      else options.publish();
    };
    if (Math.hypot(vx, vy) >= 2) inertiaFrame = boundary.requestFrame(step);
  };
  const interrupt = (
    interruptOptions: { settleImageMotion?: boolean } = {},
  ) => {
    flush();
    stopInertia();
    clearTap();
    pointer = null;
    second = null;
    pinch = null;
    samples = [];
    options.swipe?.interrupt();
    options.information?.interrupt();
    options.pullDown?.interrupt();
    if (interruptOptions.settleImageMotion !== false) options.settle();
    options.publish();
  };
  const unsubscribe = options.boundary?.subscribeInterruption?.(interrupt);
  return {
    interrupt,
    busy: () =>
      pointer !== null ||
      inertiaFrame !== null ||
      !!options.swipe?.busy() ||
      !!options.pullDown?.busy(),
    handle(input: ImageInput): "accepted" | "ignored" | "invalid" {
      if (input.type === "consume") {
        clearTap();
        if (pointer) return "ignored";
        suppressActivation = false;
        stopInertia();
        return "accepted";
      }
      if (input.type === "interrupt") {
        interrupt();
        suppressActivation = true;
        return "accepted";
      }
      if (
        input.type === "pointercancel" ||
        input.type === "lostpointercapture"
      ) {
        if (
          !pointer ||
          (pointer.id !== input.pointerId && second?.id !== input.pointerId)
        )
          return "ignored";
        interrupt();
        suppressActivation = true;
        return "accepted";
      }
      if (![input.x, input.y].every(Number.isFinite)) return "invalid";
      if (input.type === "wheel") {
        if (pointer || options.swipe?.busy() || options.pullDown?.busy())
          return "ignored";
        clearTap();
        stopInertia();
        return options.wheel(input);
      }
      if (input.type === "pointerdown") {
        if (
          (options.swipe?.busy() || options.pullDown?.busy()) &&
          input.pointerType !== "touch"
        )
          return "ignored";
        if (input.button !== undefined && input.button !== 0) return "ignored";
        if (pointer) {
          const pose = options.pose();
          if (
            pointer.type !== "touch" ||
            input.pointerType !== "touch" ||
            pointer.id === input.pointerId ||
            second ||
            pointer.swiping ||
            pointer.information ||
            pointer.closing ||
            pointer.closeTakeover ||
            pointer.takeover
          )
            return "ignored";
          flush();
          clearTap();
          pointer.dragging = "free";
          suppressActivation = true;
          second = { id: input.pointerId, latest: { x: input.x, y: input.y } };
          pinch = pose
            ? {
                from: pose,
                distance: Math.max(1, distance(pointer.latest, second.latest)),
                anchor: midpoint(pointer.latest, second.latest),
              }
            : null;
          if (pinch) {
            options.pinch(pinch.from, pinch.from.zoom, pinch.anchor, {
              x: 0,
              y: 0,
            });
            options.publish();
          }
          return "accepted";
        }
        stopInertia();
        suppressActivation = false;
        options.settle();
        samples = [];
        sample(input);
        pointer = {
          id: input.pointerId,
          type: input.pointerType,
          start: { x: input.x, y: input.y },
          latest: { x: input.x, y: input.y },
          offset: options.pose()?.offset ?? { x: 0, y: 0 },
          dragging: false,
          edges:
            input.pointerType === "touch" ? (options.edges?.() ?? null) : null,
          swiping: false,
          information: false,
          closing: false,
          verticalEligible:
            input.pointerType === "touch" && !!options.information?.eligible(),
          takeover: input.pointerType === "touch" && !!options.swipe?.busy(),
          closeTakeover:
            input.pointerType === "touch" && !!options.pullDown?.busy(),
          swipeDirection: 0,
        };
        return "accepted";
      }
      if (
        !pointer ||
        (pointer.id !== input.pointerId && second?.id !== input.pointerId)
      )
        return "ignored";
      if (second) {
        if (input.pointerId === pointer.id)
          pointer.latest = { x: input.x, y: input.y };
        else second.latest = { x: input.x, y: input.y };
        if (pinch) {
          const anchor = midpoint(pointer.latest, second.latest);
          options.pinch(
            pinch.from,
            (pinch.from.zoom * distance(pointer.latest, second.latest)) /
              pinch.distance,
            pinch.anchor,
            { x: anchor.x - pinch.anchor.x, y: anchor.y - pinch.anchor.y },
          );
          present();
        }
        if (input.type === "pointerup") {
          const remaining = input.pointerId === pointer.id ? second : pointer;
          flush();
          pointer = {
            id: remaining.id,
            type: "touch",
            start: remaining.latest,
            latest: remaining.latest,
            offset: options.pose()?.offset ?? { x: 0, y: 0 },
            dragging: "free",
            edges: null,
            swiping: false,
            information: false,
            closing: false,
            verticalEligible: false,
            takeover: false,
            closeTakeover: false,
            swipeDirection: 0,
          };
          second = null;
          pinch = null;
          samples = [];
          sample(remaining.latest);
          options.publish();
        }
        return "accepted";
      }
      sample(input);
      pointer.latest = { x: input.x, y: input.y };
      const dx = input.x - pointer.start.x;
      const dy = input.y - pointer.start.y;
      if (!pointer.dragging && Math.hypot(dx, dy) >= 8) {
        suppressActivation = true;
        const x = Math.abs(dx);
        const y = Math.abs(dy);
        pointer.dragging =
          x >= y * 1.2
            ? "x"
            : y >= x * 1.2
              ? "y"
              : Math.hypot(dx, dy) >= 16
                ? x >= y
                  ? "x"
                  : "y"
                : false;
        if (pointer.dragging) clearTap();
      }
      const firstSample = samples[0];
      const lastSample = samples.at(-1);
      const velocity =
        firstSample &&
        lastSample &&
        lastSample.time - firstSample.time >= 8 &&
        lastSample.time - firstSample.time <= 90
          ? (lastSample.x - firstSample.x) /
            ((lastSample.time - firstSample.time) / 1000)
          : 0;
      const velocityY =
        firstSample &&
        lastSample &&
        lastSample.time - firstSample.time >= 8 &&
        lastSample.time - firstSample.time <= 90
          ? (lastSample.y - firstSample.y) /
            ((lastSample.time - firstSample.time) / 1000)
          : 0;
      if (
        pointer.dragging === "y" &&
        !pointer.information &&
        !pointer.closing &&
        pointer.verticalEligible &&
        dy < 0 &&
        !pointer.closeTakeover &&
        !pointer.takeover
      ) {
        pointer.information = true;
        options.information?.begin();
      }
      if (
        pointer.dragging === "y" &&
        !pointer.information &&
        !pointer.closing &&
        pointer.verticalEligible &&
        (dy > 0 || pointer.closeTakeover) &&
        !pointer.takeover
      ) {
        pointer.closing = true;
        options.pullDown?.begin();
      }
      if (
        pointer.dragging === "x" &&
        !pointer.swiping &&
        !pointer.closeTakeover &&
        pointer.edges &&
        (pointer.takeover ||
          (dx < 0 ? pointer.edges.next : pointer.edges.previous))
      ) {
        pointer.swiping = true;
        pointer.swipeDirection = Math.sign(dx);
        options.swipe?.begin();
      }
      if (pointer.closing) {
        const height = options.pullDown?.height() ?? 1;
        options.pullDown?.move(dy / height, velocityY / height);
      } else if (pointer.information) {
        const height = options.information?.height() ?? 1;
        options.information?.move(-dy / height, -velocityY / height);
      } else if (pointer.swiping && pointer.edges) {
        const allowed = pointer.takeover || dx * pointer.swipeDirection >= 0;
        options.swipe?.move(
          allowed ? dx / pointer.edges.width : 0,
          allowed ? velocity / pointer.edges.width : 0,
        );
        if (!allowed) {
          options.pan({ x: pointer.offset.x + dx, y: pointer.offset.y + dy });
          present();
        }
      } else if (
        pointer.dragging &&
        !pointer.takeover &&
        !pointer.closeTakeover
      ) {
        options.pan({ x: pointer.offset.x + dx, y: pointer.offset.y + dy });
        present();
      }
      if (!pointer || input.type !== "pointerup") return "accepted";
      const dragged = pointer.dragging;
      const touch = pointer.type === "touch";
      const swiping = pointer.swiping;
      const information = pointer.information;
      const closing = pointer.closing;
      const takeover = pointer.takeover;
      const closeTakeover = pointer.closeTakeover;
      const width = pointer.edges?.width ?? 1;
      const releaseVelocity =
        !takeover && dx * pointer.swipeDirection < 0 ? 0 : velocity;
      pointer = null;
      if (closing) {
        flush();
        options.pullDown?.release(velocityY / (options.pullDown.height() || 1));
        options.publish();
        return "accepted";
      }
      if (information) {
        flush();
        options.information?.release(
          -velocityY / (options.information.height() || 1),
        );
        options.publish();
        return "accepted";
      }
      if (swiping) {
        flush();
        options.swipe?.release(releaseVelocity / width);
        options.publish();
        return "accepted";
      }
      if (takeover || closeTakeover) {
        clearTap();
        return "accepted";
      }
      if (dragged) {
        flush();
        if (touch) startInertia();
        options.publish();
        return "accepted";
      }
      if (
        tap &&
        now() - tap.time <= 300 &&
        Math.hypot(input.x - tap.x, input.y - tap.y) <= 24
      ) {
        clearTap();
        options.doubleTap(input);
        return "accepted";
      }
      clearTap();
      tap = { x: input.x, y: input.y, time: now() };
      timer = setTimeout(() => {
        clearTap();
        options.singleTap();
      }, 300);
      return "accepted";
    },
    allowCommand() {
      if (pointer || options.swipe?.busy() || options.pullDown?.busy())
        return false;
      stopInertia();
      clearTap();
      return true;
    },
    allowActivation: () => !suppressActivation,
    dispose() {
      presentationGeneration++;
      unsubscribe?.();
      stopInertia();
      pointer = null;
      second = null;
      pinch = null;
      samples = [];
      clearTap();
      if (frame !== null) options.boundary?.cancelFrame(frame);
      frame = null;
    },
  };
}
