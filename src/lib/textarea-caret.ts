/**
 * Custom caret height vs CSS font-size — closer to a normal text caret than
 * 1em, but well below notebook line-height so wrap does not enlarge it.
 */
export const QT_LINED_CARET_EM = 1.3;

/** Height for `.qt-lined-caret`, clamped under the line box. */
export function linedCaretHeight(fontSize: number, lineHeight: number): number {
  const target = fontSize * QT_LINED_CARET_EM;
  // Stay clearly below the notebook line box (native caret used the full box).
  const max = lineHeight * 0.72;
  return Math.min(target, max);
}

/**
 * Vertical translate for `.qt-lined-caret`.
 *
 * `contentTop` is the mirror marker's offsetTop — the inline **content-box**
 * top after half-leading, not the line-box top. Center the caret in that
 * content box so it lines up with Hangul/Latin glyphs (centering in the full
 * line-height on top of offsetTop double-counts half-leading and sits low).
 */
export function linedCaretY(
  contentTop: number,
  contentHeight: number,
  caretHeight: number,
): number {
  return contentTop + (contentHeight - caretHeight) / 2;
}

/**
 * Soft trailing spaces through EOL behave differently in a textarea vs a
 * `pre-wrap` mirror div: the div wraps them (and a following ZWSP) onto the
 * next line, while the textarea keeps one line and does not grow scrollHeight.
 * When the caret sits in that run, strip those spaces for the mirror prefix.
 */
export function mirrorPrefixForTextarea(
  value: string,
  position: number,
  stripTrailingSoftSpaces: boolean,
): { prefix: string; marker: string; suffix: string } {
  let prefix = value.slice(0, position);
  const ch = value.charAt(position);
  let marker = ch && ch !== "\n" ? ch : "\u200b";
  let suffix = ch
    ? value.slice(position + (ch === "\n" ? 0 : 1))
    : "";

  if (stripTrailingSoftSpaces) {
    const afterSameLine = value.slice(position).split("\n")[0] ?? "";
    if (afterSameLine.trim() === "" && /[ \t]$/.test(prefix)) {
      prefix = prefix.replace(/[ \t]+$/, "");
      // Caret is in the trailing soft-space run — pin to end of real content.
      marker = "\u200b";
      suffix = "";
    }
  }

  return { prefix, marker, suffix };
}

type CaretMetrics = {
  top: number;
  left: number;
  fontSize: number;
  lineHeight: number;
  contentHeight: number;
};

function measureMirrorCaret(
  el: HTMLTextAreaElement,
  value: string,
  position: number,
  stripTrailingSoftSpaces: boolean,
): CaretMetrics {
  const style = getComputedStyle(el);
  const div = document.createElement("div");
  const span = document.createElement("span");

  const copy = [
    "boxSizing",
    "width",
    "height",
    "overflowX",
    "overflowY",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "fontStyle",
    "fontVariant",
    "fontWeight",
    "fontStretch",
    "fontSize",
    "fontSizeAdjust",
    "lineHeight",
    "fontFamily",
    "textAlign",
    "textTransform",
    "textIndent",
    "textDecoration",
    "letterSpacing",
    "wordSpacing",
    "tabSize",
    "whiteSpace",
    "wordBreak",
    "overflowWrap",
    "direction",
  ] as const;

  div.style.position = "absolute";
  div.style.visibility = "hidden";
  div.style.top = "0";
  div.style.left = "-9999px";
  div.style.whiteSpace = "pre-wrap";
  div.style.wordWrap = "break-word";
  div.style.overflowWrap = "break-word";

  for (const prop of copy) {
    div.style[prop] = style[prop];
  }

  // Match textarea content box width (clientWidth includes padding).
  div.style.width = `${el.clientWidth}px`;
  div.style.height = "auto";
  div.style.border = "0";
  div.style.padding = style.padding;

  const { prefix, marker, suffix } = mirrorPrefixForTextarea(
    value,
    position,
    stripTrailingSoftSpaces,
  );
  div.textContent = prefix;
  // Single-line marker only — never the full remainder (multi-line offsetHeight
  // would shove linedCaretY between notebook rows).
  span.textContent = marker;
  div.appendChild(span);
  if (suffix) {
    div.appendChild(document.createTextNode(suffix));
  }
  document.body.appendChild(div);

  const fontSize = Number.parseFloat(style.fontSize) || 17;
  const lineHeightRaw = style.lineHeight;
  const lineHeight =
    lineHeightRaw === "normal"
      ? fontSize * 1.2
      : Number.parseFloat(lineHeightRaw) || fontSize * 1.2;

  // offsetTop describes the inline content box (after half-leading), not the
  // full line box — see linedCaretY. Prefer the marker's content height; if a
  // browser reports the line box (or anything taller), fall back to fontSize
  // so we do not double-count half-leading.
  let top = span.offsetTop - el.scrollTop + el.clientTop;
  let left = span.offsetLeft - el.scrollLeft + el.clientLeft;
  const measured = span.offsetHeight || fontSize;
  // Multi-line or full line-box heights (≥ ~0.85×line) must not drive Y.
  const contentHeight =
    measured >= lineHeight * 0.85 ? fontSize : measured;

  document.body.removeChild(div);

  // Textarea clips overflowing soft trailing spaces (scrollWidth stays put).
  // Keep the custom caret inside the content box so it does not sit past the
  // edge or look like mid-word clipping.
  const maxLeft = Math.max(0, el.clientWidth - 2);
  if (left > maxLeft) left = maxLeft;
  if (left < 0) left = 0;

  return { top, left, fontSize, lineHeight, contentHeight };
}

/**
 * Mirror-div caret metrics for a <textarea>.
 * Returns content-box top/left (after half-leading) plus fontSize / lineHeight
 * / contentHeight so callers can draw a stable caret centered on the glyphs.
 *
 * The marker span must stay **one line** (one char or ZWSP). Putting the entire
 * remainder in the span makes `offsetHeight` grow with trailing lines, so
 * linedCaretY drops the caret between rows when the selection is on an earlier
 * line.
 *
 * Soft trailing spaces: a `pre-wrap` mirror wraps them onto the next line, but
 * the textarea does not (scrollHeight stays). When the mirror line is ahead of
 * the textarea line count, remeasure with those spaces stripped so caret X/Y
 * (and scroll-into-view) stay on the real end of the line.
 */
export function getTextareaCaretMetrics(
  el: HTMLTextAreaElement,
  position: number,
): CaretMetrics {
  const value = el.value;
  let metrics = measureMirrorCaret(el, value, position, false);

  const taLines = Math.max(
    1,
    Math.round(el.scrollHeight / metrics.lineHeight),
  );
  const mirrorLine = Math.max(
    0,
    Math.floor(metrics.top / metrics.lineHeight),
  );

  if (mirrorLine >= taLines) {
    metrics = measureMirrorCaret(el, value, position, true);
  }

  return metrics;
}
