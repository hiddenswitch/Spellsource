export interface ChatScrollPolicyInput {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  hasNonCollapsedSelection: boolean;
  isOwnSend: boolean;
  bottomThresholdPx?: number;
}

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
