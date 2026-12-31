export interface ChatScrollPolicyInput {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  hasNonCollapsedSelection: boolean;
  isOwnSend: boolean;
  bottomThresholdPx?: number;
}

export const REPIN_BOTTOM_THRESHOLD_PX = 12;

export function isNearChatBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  thresholdPx = 80,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= thresholdPx;
}

export function hasActiveTextSelection(): boolean {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") {
    return false;
  }
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

/**
 * Decides whether incoming chat messages / stream chunks should auto-scroll the viewport.
 * Never yanks a reader who is scrolled up in history or actively selecting text.
 */
export function shouldAutoScrollChat(input: ChatScrollPolicyInput): boolean {
  if (input.isOwnSend) return true;
  if (input.hasNonCollapsedSelection) return false;
  return isNearChatBottom(
    input.scrollHeight,
    input.scrollTop,
    input.clientHeight,
    input.bottomThresholdPx ?? 80,
  );
}

export interface ReaderAnchor {
  element: HTMLElement;
  messageId: string | null;
  offsetTop: number;
}

export interface ScrollToBottomOptions {
  ownSend?: boolean;
  force?: boolean;
}

export interface WorkshopViewportScrollController {
  readonly isFollowingBottom: boolean;
  readonly isAtBottom: boolean;
  readonly readerAnchor: ReaderAnchor | null;
  scrollToBottom: (behavior?: ScrollBehavior, options?: ScrollToBottomOptions) => void;
  scrollIfFollowing: (behavior?: ScrollBehavior) => void;
  unpinFromBottom: () => void;
  handleWheel: (event: WheelEvent) => void;
  syncLayout: () => void;
  resetForThread: () => void;
  detach: () => void;
}

const controllerRegistry = new WeakMap<HTMLElement, WorkshopViewportScrollController>();

export function getWorkshopViewportScrollController(
  viewport: HTMLElement | null | undefined,
): WorkshopViewportScrollController | undefined {
  return viewport ? controllerRegistry.get(viewport) : undefined;
}

/**
 * Invoked before embedded canvas gesture guards call stopImmediatePropagation() on window wheel
 * events so scrolling upward over a live Unity preview immediately unpins bottom-following.
 */
export function notifyWorkshopViewportWheel(event: WheelEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const viewport = target.closest<HTMLElement>("[data-workshop-viewport]");
  if (!viewport) return;
  controllerRegistry.get(viewport)?.handleWheel(event);
}

const MESSAGE_SELECTOR = "[data-message-id]";
const INNER_BLOCK_SELECTOR = [
  "[data-tool-call-id]",
  "[data-testid='study-presentation']",
  "[data-testid='multimedia-art-variations-grid']",
  "figure",
  "details",
  "section",
  "p",
  "pre",
  "table",
  "blockquote",
  "ul",
  "ol",
  "h1",
  "h2",
  "h3",
  "h4",
].join(", ");

const EDITABLE_OR_KEY_CONSUMER_SELECTOR = [
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "input:not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit']):not([type='reset']):not([type='image']):not([type='file']):not([type='color'])",
  "[role='slider']",
  "[role='listbox']",
  "[role='combobox']",
  "[role='menuitem']",
  "[aria-label='Resize match height']",
].join(", ");

const DISCLOSURE_SELECTOR = "[aria-expanded], summary";

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isOpeningDisclosure(target: Element): boolean {
  const control = target.closest(DISCLOSURE_SELECTOR);
  if (!control) return false;
  if (control.tagName === "SUMMARY") {
    return control.parentElement?.hasAttribute("open") === false;
  }
  const popup = control.getAttribute("aria-haspopup");
  return (
    control.getAttribute("aria-expanded") === "false" &&
    (popup === null || popup === "false") &&
    control.getAttribute("role") !== "combobox"
  );
}

function nestedScrollerConsumesUpward(target: EventTarget | null, viewport: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== viewport) {
    if (node instanceof HTMLElement && node.scrollTop > 0 && node.scrollHeight > node.clientHeight + 1) {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function isUpwardScrollKey(event: KeyboardEvent): boolean {
  if (event.altKey) return false;
  if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") {
    return true;
  }
  return event.key === " " && event.shiftKey && !event.ctrlKey && !event.metaKey;
}

function isScrollbarGutterPointerDown(event: PointerEvent, viewport: HTMLElement): boolean {
  if (event.target !== viewport) return false;
  const rect = viewport.getBoundingClientRect();
  const contentLeft = rect.left + viewport.clientLeft;
  const contentRight = contentLeft + viewport.clientWidth;
  const contentBottom = rect.top + viewport.clientTop + viewport.clientHeight;
  return (
    event.clientX >= contentRight - 2 ||
    event.clientX <= contentLeft + 2 ||
    event.clientY >= contentBottom - 2
  );
}

function findMessageById(viewport: HTMLElement, messageId: string): HTMLElement | null {
  const nodes = viewport.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR);
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].dataset.messageId === messageId) return nodes[i];
  }
  return null;
}

export function captureReaderAnchor(viewport: HTMLElement): ReaderAnchor | null {
  const vpRect = viewport.getBoundingClientRect();
  const vpTop = vpRect.top;
  const vpBottom = vpRect.bottom;
  if (vpRect.height <= 0) return null;

  const messages = viewport.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR);
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const msgRect = msg.getBoundingClientRect();
    if (msgRect.height <= 0 || msgRect.bottom <= vpTop + 2) continue;
    if (msgRect.top >= vpBottom) break;

    const messageId = msg.dataset.messageId ?? null;
    if (msgRect.top >= vpTop - 4) {
      return {
        element: msg,
        messageId,
        offsetTop: msgRect.top - vpTop,
      };
    }

    // Tall message spanning above the viewport top: anchor on the first visible inner block
    // so media/thinking height changes earlier inside the same message also preserve reading line.
    const blocks = msg.querySelectorAll<HTMLElement>(INNER_BLOCK_SELECTOR);
    let fallbackSpanning: HTMLElement | null = null;
    let fallbackOffset = 0;
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j];
      const bRect = block.getBoundingClientRect();
      if (bRect.height <= 0 || bRect.bottom <= vpTop + 4) continue;
      if (bRect.top >= vpBottom) break;
      const pos = getComputedStyle(block).position;
      if (pos === "absolute" || pos === "fixed") continue;
      if (bRect.top >= vpTop - 4) {
        return {
          element: block,
          messageId,
          offsetTop: bRect.top - vpTop,
        };
      }
      if (!fallbackSpanning) {
        fallbackSpanning = block;
        fallbackOffset = bRect.top - vpTop;
      }
    }

    if (fallbackSpanning) {
      return {
        element: fallbackSpanning,
        messageId,
        offsetTop: fallbackOffset,
      };
    }

    return {
      element: msg,
      messageId,
      offsetTop: msgRect.top - vpTop,
    };
  }

  return null;
}

export function createWorkshopViewportScrollController(
  viewport: HTMLElement,
): WorkshopViewportScrollController {
  controllerRegistry.get(viewport)?.detach();

  let followBottom = true;
  let readerAnchor: ReaderAnchor | null = null;
  let scrollbarDragActive = false;
  let gripResizeActive = false;
  let userUpwardIntentUntil = 0;
  let lastScrollTop = viewport.scrollTop;
  let lastScrollHeight = viewport.scrollHeight;
  let lastClientHeight = viewport.clientHeight;
  let lastTouchY: number | null = null;
  let programmaticTargetTop: number | null = null;
  let programmaticGuardUntil = 0;
  let smoothOwnSendUntil = 0;
  let smoothSettleTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingRafId: number | null = null;
  let detached = false;

  const observedChildren = new Set<Element>();

  const computeDistanceFromBottom = (): number =>
    Math.max(0, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight);

  const computeIsAtBottom = (): boolean =>
    computeDistanceFromBottom() <= REPIN_BOTTOM_THRESHOLD_PX;

  const cancelPendingRaf = () => {
    if (pendingRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(pendingRafId);
      pendingRafId = null;
    }
    if (smoothSettleTimer !== null) {
      clearTimeout(smoothSettleTimer);
      smoothSettleTimer = null;
    }
  };

  const writeProgrammaticScrollTop = (targetTop: number, behavior: ScrollBehavior = "instant") => {
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const clampedTop = Math.max(0, Math.min(maxTop, targetTop));
    programmaticTargetTop = clampedTop;
    programmaticGuardUntil = nowMs() + (behavior === "smooth" ? 450 : 64);

    if (behavior === "smooth" && typeof viewport.scrollTo === "function") {
      viewport.scrollTo({ top: clampedTop, behavior: "smooth" });
    } else {
      smoothOwnSendUntil = 0;
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top: clampedTop, behavior: "instant" as ScrollBehavior });
      }
      if (Math.abs(viewport.scrollTop - clampedTop) >= 1) {
        viewport.scrollTop = clampedTop;
      }
    }
    lastScrollTop = viewport.scrollTop;
    lastScrollHeight = viewport.scrollHeight;
    lastClientHeight = viewport.clientHeight;
  };

  const haltProgrammaticSmoothScrollIfActive = () => {
    if (smoothOwnSendUntil > nowMs()) {
      smoothOwnSendUntil = 0;
      programmaticTargetTop = viewport.scrollTop;
      programmaticGuardUntil = nowMs() + 32;
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top: viewport.scrollTop, behavior: "instant" as ScrollBehavior });
      } else {
        viewport.scrollTop = viewport.scrollTop;
      }
    }
  };

  const unpinFromBottom = () => {
    cancelPendingRaf();
    haltProgrammaticSmoothScrollIfActive();
    programmaticTargetTop = null;
    programmaticGuardUntil = 0;
    followBottom = false;
    readerAnchor = captureReaderAnchor(viewport);
  };

  const restoreReaderAnchorOnLayoutChange = () => {
    if (followBottom || scrollbarDragActive || gripResizeActive || !readerAnchor) return;

    let anchorEl: HTMLElement | null = readerAnchor.element;
    if (!anchorEl.isConnected || !viewport.contains(anchorEl)) {
      anchorEl = readerAnchor.messageId ? findMessageById(viewport, readerAnchor.messageId) : null;
      if (!anchorEl) {
        readerAnchor = captureReaderAnchor(viewport);
        return;
      }
      readerAnchor = {
        element: anchorEl,
        messageId: readerAnchor.messageId,
        offsetTop: readerAnchor.offsetTop,
      };
    }

    const vpTop = viewport.getBoundingClientRect().top;
    const currentOffset = anchorEl.getBoundingClientRect().top - vpTop;
    const delta = currentOffset - readerAnchor.offsetTop;
    if (Math.abs(delta) >= 1) {
      writeProgrammaticScrollTop(viewport.scrollTop + delta, "instant");
      readerAnchor = {
        element: anchorEl,
        messageId: readerAnchor.messageId,
        offsetTop: anchorEl.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
      };
    }
  };

  const syncLayout = () => {
    if (detached) return;
    if (followBottom) {
      if (scrollbarDragActive || hasActiveTextSelection()) return;
      if (smoothOwnSendUntil > nowMs()) {
        // Let the single in-flight smooth scroll run without restarting its ease-in curve on every token;
        // smoothSettleTimer snaps to the live bottom as soon as the 260ms smooth window finishes.
        return;
      }
      if (computeDistanceFromBottom() > 0.5) {
        writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
      } else {
        lastScrollTop = viewport.scrollTop;
        lastScrollHeight = viewport.scrollHeight;
        lastClientHeight = viewport.clientHeight;
      }
      return;
    }
    restoreReaderAnchorOnLayoutChange();
  };

  const onScroll = () => {
    if (detached) return;
    const now = nowMs();
    const currentTop = viewport.scrollTop;
    const currentHeight = viewport.scrollHeight;
    const currentClientHeight = viewport.clientHeight;

    if (
      programmaticTargetTop !== null &&
      now <= programmaticGuardUntil &&
      smoothOwnSendUntil <= now &&
      Math.abs(currentTop - programmaticTargetTop) <= 2
    ) {
      lastScrollTop = currentTop;
      lastScrollHeight = currentHeight;
      lastClientHeight = currentClientHeight;
      programmaticTargetTop = null;
      if (!followBottom) {
        readerAnchor = captureReaderAnchor(viewport);
      }
      return;
    }

    const atBottom = computeIsAtBottom();
    const movedUp = currentTop < lastScrollTop - 0.5;
    const dimensionsStable =
      currentHeight === lastScrollHeight && currentClientHeight === lastClientHeight;
    const userUpwardScroll =
      scrollbarDragActive ||
      now <= userUpwardIntentUntil ||
      (movedUp && dimensionsStable);

    if (smoothOwnSendUntil > now) {
      if (movedUp && (scrollbarDragActive || now <= userUpwardIntentUntil)) {
        unpinFromBottom();
      } else if (atBottom) {
        smoothOwnSendUntil = 0;
        followBottom = true;
        readerAnchor = null;
      }
      lastScrollTop = currentTop;
      lastScrollHeight = currentHeight;
      lastClientHeight = currentClientHeight;
      return;
    }

    if (atBottom) {
      if (!scrollbarDragActive && now > userUpwardIntentUntil) {
        followBottom = true;
        readerAnchor = null;
      }
    } else if (movedUp && userUpwardScroll) {
      followBottom = false;
      readerAnchor = captureReaderAnchor(viewport);
    } else if (scrollbarDragActive) {
      followBottom = false;
      readerAnchor = captureReaderAnchor(viewport);
    } else if (!followBottom) {
      readerAnchor = captureReaderAnchor(viewport);
    } else if (followBottom && computeDistanceFromBottom() > 0.5) {
      // Browser clamped scrollTop during an intermediate layout pass without any user scroll; restore pin.
      writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
    }

    lastScrollTop = viewport.scrollTop;
    lastScrollHeight = viewport.scrollHeight;
    lastClientHeight = viewport.clientHeight;
  };

  const handleWheel = (event: WheelEvent) => {
    if (detached) return;
    const target = event.target;
    if (!(target instanceof Node) || !viewport.contains(target)) return;
    if (event.ctrlKey || event.metaKey) return;

    const isUpward = event.deltaMode !== 0 ? event.deltaY < 0 : event.deltaY <= -0.5;
    if (!isUpward) {
      if (event.deltaY > 0.5) {
        userUpwardIntentUntil = 0;
      }
      return;
    }
    if (nestedScrollerConsumesUpward(target, viewport)) return;
    if (viewport.scrollHeight <= viewport.clientHeight + 1 && !followBottom) return;

    userUpwardIntentUntil = nowMs() + 900;
    unpinFromBottom();
  };

  const isTouchInsideWebGLCanvas = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    Boolean(
      target.closest(
        "[data-testid='spellsource-webgl-embedded-root'], [data-testid='spellsource-webgl-fullscreen-root'], canvas"
      )
    );

  const onTouchStart = (event: TouchEvent) => {
    if (detached) return;
    const target = event.target;
    if (
      !(target instanceof Node) ||
      !viewport.contains(target) ||
      event.touches.length !== 1 ||
      isTouchInsideWebGLCanvas(target)
    ) {
      lastTouchY = null;
      return;
    }
    lastTouchY = event.touches[0].clientY;
  };

  const onTouchMove = (event: TouchEvent) => {
    if (detached || event.defaultPrevented) return;
    const target = event.target;
    if (
      !(target instanceof Node) ||
      !viewport.contains(target) ||
      event.touches.length !== 1 ||
      isTouchInsideWebGLCanvas(target)
    ) {
      lastTouchY = null;
      return;
    }
    const y = event.touches[0].clientY;
    if (lastTouchY !== null && y > lastTouchY + 1 && !nestedScrollerConsumesUpward(target, viewport)) {
      userUpwardIntentUntil = nowMs() + 1200;
      unpinFromBottom();
    } else if (lastTouchY !== null && y < lastTouchY - 1) {
      userUpwardIntentUntil = 0;
    }
    lastTouchY = y;
  };

  const onTouchEnd = () => {
    lastTouchY = null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (detached || event.defaultPrevented) return;
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const targetEl = event.target instanceof Element ? event.target : activeEl;
    if (targetEl?.closest(EDITABLE_OR_KEY_CONSUMER_SELECTOR)) return;
    if (activeEl?.closest(EDITABLE_OR_KEY_CONSUMER_SELECTOR)) return;

    // Do not intercept when an external modal/dialog owns focus outside the viewport.
    const dialog = activeEl?.closest("[role='dialog'], [aria-modal='true']");
    if (dialog && !viewport.contains(dialog)) return;

    const focusOnBody =
      !activeEl ||
      activeEl === document.body ||
      activeEl === document.documentElement;
    const focusInViewport = Boolean(activeEl && viewport.contains(activeEl));

    if (!focusInViewport && !focusOnBody) return;

    // Do not hijack Space/Enter on interactive controls inside the viewport.
    if (
      event.key === " " &&
      activeEl &&
      activeEl !== viewport &&
      activeEl.matches("button, summary, a[href], [role='button']")
    ) {
      return;
    }

    if (isUpwardScrollKey(event)) {
      if (!nestedScrollerConsumesUpward(targetEl, viewport)) {
        userUpwardIntentUntil = nowMs() + 900;
        unpinFromBottom();
      }
      if (focusOnBody && viewport.scrollHeight > viewport.clientHeight + 1) {
        const step =
          event.key === "ArrowUp"
            ? -48
            : event.key === "Home"
              ? -viewport.scrollHeight
              : -Math.max(120, Math.round(viewport.clientHeight * 0.88));
        event.preventDefault();
        viewport.scrollBy({ top: step, behavior: "auto" });
      }
      return;
    }

    if (
      event.key === "ArrowDown" ||
      event.key === "PageDown" ||
      event.key === "End" ||
      (event.key === " " && !event.shiftKey)
    ) {
      userUpwardIntentUntil = 0;
    }

    // Support downward keyboard scrolling when focus rests on document.body in fixed workspace.
    if (
      focusOnBody &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      viewport.scrollHeight > viewport.clientHeight + 1 &&
      (event.key === "ArrowDown" ||
        event.key === "PageDown" ||
        event.key === "End" ||
        (event.key === " " && !event.shiftKey))
    ) {
      const step =
        event.key === "ArrowDown"
          ? 48
          : event.key === "End"
            ? viewport.scrollHeight
            : Math.max(120, Math.round(viewport.clientHeight * 0.88));
      event.preventDefault();
      viewport.scrollBy({ top: step, behavior: "auto" });
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (detached) return;
    if (event.button === 1 && event.target instanceof Node && viewport.contains(event.target)) {
      // Middle-mouse autoscroll gesture
      userUpwardIntentUntil = nowMs() + 10_000;
      return;
    }
    if (isScrollbarGutterPointerDown(event, viewport)) {
      scrollbarDragActive = true;
      cancelPendingRaf();
      haltProgrammaticSmoothScrollIfActive();
      return;
    }
    if (
      event.target instanceof Element &&
      viewport.contains(event.target) &&
      event.target.closest("[aria-label='Resize match height']")
    ) {
      gripResizeActive = true;
    }
  };

  const onPointerUp = () => {
    if (scrollbarDragActive) {
      scrollbarDragActive = false;
      if (computeIsAtBottom()) {
        followBottom = true;
        readerAnchor = null;
      } else {
        followBottom = false;
        readerAnchor = captureReaderAnchor(viewport);
      }
    }
    if (gripResizeActive) {
      gripResizeActive = false;
      if (!followBottom) {
        readerAnchor = captureReaderAnchor(viewport);
      }
    }
  };

  const onClickCapture = (event: MouseEvent) => {
    if (detached) return;
    const target = event.target;
    if (!(target instanceof Element) || !viewport.contains(target)) return;
    if (!target.closest(MESSAGE_SELECTOR)) return;
    if (target.closest(EDITABLE_OR_KEY_CONSUMER_SELECTOR)) return;
    if (isOpeningDisclosure(target)) {
      unpinFromBottom();
    }
  };

  const onMediaLoadCapture = (event: Event) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === "IMG" || tag === "VIDEO" || tag === "CANVAS") {
      syncLayout();
    }
  };

  let resizeObserver: ResizeObserver | null = null;
  const syncObservedChildren = () => {
    if (!resizeObserver) return;
    const currentChildren = new Set<Element>(Array.from(viewport.children));
    for (const prev of Array.from(observedChildren)) {
      if (!currentChildren.has(prev)) {
        resizeObserver.unobserve(prev);
        observedChildren.delete(prev);
      }
    }
    for (const child of Array.from(currentChildren)) {
      if (!observedChildren.has(child)) {
        resizeObserver.observe(child);
        observedChildren.add(child);
      }
    }
  };

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      syncLayout();
    });
    resizeObserver.observe(viewport);
    syncObservedChildren();
  }

  let mutationObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function") {
    mutationObserver = new MutationObserver(() => {
      syncObservedChildren();
      syncLayout();
    });
    mutationObserver.observe(viewport, { childList: true, subtree: false });
  }

  viewport.addEventListener("scroll", onScroll, { passive: true });
  viewport.addEventListener("pointerdown", onPointerDown, { passive: true });
  viewport.addEventListener("click", onClickCapture, true);
  viewport.addEventListener("load", onMediaLoadCapture, true);

  const win = viewport.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (win) {
    win.addEventListener("wheel", handleWheel, { capture: true, passive: true });
    win.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: true });
    win.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
    win.addEventListener("touchcancel", onTouchEnd, { capture: true, passive: true });
    win.addEventListener("keydown", onKeyDown, { capture: true });
    win.addEventListener("pointerup", onPointerUp, { capture: true, passive: true });
    win.addEventListener("pointercancel", onPointerUp, { capture: true, passive: true });
  }

  // Initial pin to bottom on mount if content already overflows, and re-sync once web fonts settle.
  if (viewport.scrollHeight > viewport.clientHeight) {
    writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
  }
  const docFonts = viewport.ownerDocument?.fonts;
  if (docFonts?.ready) {
    void docFonts.ready.then(() => {
      if (!detached) syncLayout();
    });
  }

  const scrollToBottom = (behavior: ScrollBehavior = "auto", options?: ScrollToBottomOptions) => {
    if (detached) return;
    const isExplicitOwnSend = Boolean(options?.ownSend || options?.force);
    if (!isExplicitOwnSend && (!followBottom || hasActiveTextSelection())) {
      return;
    }
    followBottom = true;
    readerAnchor = null;
    userUpwardIntentUntil = 0;
    cancelPendingRaf();
    const effectiveBehavior: ScrollBehavior =
      behavior === "smooth" &&
      !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "smooth"
        : "instant";
    if (effectiveBehavior === "smooth") {
      smoothOwnSendUntil = nowMs() + 260;
      smoothSettleTimer = setTimeout(() => {
        smoothSettleTimer = null;
        smoothOwnSendUntil = 0;
        if (!detached && followBottom && !scrollbarDragActive && !hasActiveTextSelection()) {
          writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
        }
      }, 270);
    } else {
      smoothOwnSendUntil = 0;
    }
    writeProgrammaticScrollTop(viewport.scrollHeight, effectiveBehavior);
    if (effectiveBehavior !== "smooth" && typeof requestAnimationFrame === "function") {
      pendingRafId = requestAnimationFrame(() => {
        pendingRafId = null;
        if (!detached && followBottom && !scrollbarDragActive && !hasActiveTextSelection()) {
          writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
        }
      });
    }
  };

  const scrollIfFollowing = (behavior: ScrollBehavior = "instant") => {
    if (detached || !followBottom || scrollbarDragActive || hasActiveTextSelection()) return;
    scrollToBottom(behavior, { ownSend: false });
  };

  const resetForThread = () => {
    if (detached) return;
    cancelPendingRaf();
    followBottom = true;
    readerAnchor = null;
    userUpwardIntentUntil = 0;
    smoothOwnSendUntil = 0;
    writeProgrammaticScrollTop(viewport.scrollHeight, "instant");
  };

  const detach = () => {
    if (detached) return;
    detached = true;
    cancelPendingRaf();
    resizeObserver?.disconnect();
    observedChildren.clear();
    mutationObserver?.disconnect();
    viewport.removeEventListener("scroll", onScroll);
    viewport.removeEventListener("pointerdown", onPointerDown);
    viewport.removeEventListener("click", onClickCapture, true);
    viewport.removeEventListener("load", onMediaLoadCapture, true);
    if (win) {
      win.removeEventListener("wheel", handleWheel, true);
      win.removeEventListener("touchstart", onTouchStart, true);
      win.removeEventListener("touchmove", onTouchMove, true);
      win.removeEventListener("touchend", onTouchEnd, true);
      win.removeEventListener("touchcancel", onTouchEnd, true);
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("pointerup", onPointerUp, true);
      win.removeEventListener("pointercancel", onPointerUp, true);
    }
    if (controllerRegistry.get(viewport) === controller) {
      controllerRegistry.delete(viewport);
    }
  };

  const controller: WorkshopViewportScrollController = {
    get isFollowingBottom() {
      return followBottom;
    },
    get isAtBottom() {
      return computeIsAtBottom();
    },
    get readerAnchor() {
      return readerAnchor;
    },
    scrollToBottom,
    scrollIfFollowing,
    unpinFromBottom,
    handleWheel,
    syncLayout,
    resetForThread,
    detach,
  };

  controllerRegistry.set(viewport, controller);
  return controller;
}
