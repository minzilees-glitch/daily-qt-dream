/**
 * Keep a QT lined caret clear of the floating BottomNav capsule
 * (and the visual viewport when the soft keyboard is open).
 *
 * Always use the caller-provided caret metrics (just measured). Do not read
 * `.qt-lined-caret` from the DOM — that node still reflects the previous
 * paint until React commits.
 */

/** Air between active line/caret bottom and the nav-glass top. */
const LINE_CLEARANCE_PX = 28;

function capsuleTopPx(): number | null {
  const glass = document.querySelector<HTMLElement>(".nav-glass");
  if (glass) return glass.getBoundingClientRect().top;
  const nav = document.querySelector<HTMLElement>('nav[aria-label="하단 메뉴"]');
  return nav ? nav.getBoundingClientRect().top : null;
}

/**
 * Real page/drawer scroller. Do not walk overflow parents blindly:
 * `overflow-x: hidden` + `overflow-y: visible` computes as `overflow-y: auto`
 * (CSS quirk), so `.premium-qt-root` looks scrollable but only moves ~nav pad.
 */
function nearestScrollParent(el: HTMLElement): HTMLElement | null {
  const named = el.closest(".phone-scroll, .premium-history-sheet-scroll");
  if (named instanceof HTMLElement) return named;

  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    const oy = style.overflowY;
    if (
      (oy === "auto" || oy === "scroll" || oy === "overlay") &&
      style.overflowX !== "hidden" &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  const se = document.scrollingElement;
  return se instanceof HTMLElement ? se : null;
}

/**
 * Scroll so textarea-local caretY..caretY+caretH stays above `.nav-glass`.
 */
export function scrollCaretAboveBottomChrome(
  textarea: HTMLTextAreaElement,
  caretY: number,
  caretH: number,
): void {
  const scroller = nearestScrollParent(textarea);
  if (!scroller) return;

  const taRect = textarea.getBoundingClientRect();
  const caretTop = taRect.top + caretY;
  const caretBottom = caretTop + caretH;

  const glassTop = capsuleTopPx();
  let limitBottom =
    glassTop != null
      ? glassTop - LINE_CLEARANCE_PX
      : scroller.getBoundingClientRect().bottom - 72;

  const vv = window.visualViewport;
  if (vv) {
    const vvBottom = vv.offsetTop + vv.height;
    limitBottom = Math.min(limitBottom, vvBottom - LINE_CLEARANCE_PX);
    if (glassTop != null && glassTop < vvBottom) {
      limitBottom = Math.min(limitBottom, glassTop - LINE_CLEARANCE_PX);
    }
  }

  if (caretBottom > limitBottom + 0.5) {
    scroller.scrollTop += caretBottom - limitBottom;
  }

  const limitTop = scroller.getBoundingClientRect().top + 12;
  if (caretTop < limitTop) {
    scroller.scrollTop -= limitTop - caretTop;
  }
}
