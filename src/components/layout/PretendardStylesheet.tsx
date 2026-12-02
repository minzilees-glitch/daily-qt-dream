const HREF = "/fonts/pretendard-variable.css";

/** Inline boot: start stylesheet fetch without blocking first paint. */
export const PRETENDARD_BOOTSTRAP = `(function(){var l=document.createElement('link');l.rel='stylesheet';l.href='${HREF}';l.media='print';l.onload=function(){this.media='all'};document.head.appendChild(l);})();`;

/**
 * Self-hosted Pretendard Variable (dynamic unicode-range subsets).
 * Replaces the jsDelivr full static CSS + ~750KiB Regular/Bold downloads.
 * Stylesheet is applied via `PRETENDARD_BOOTSTRAP` (non-blocking); preload hints early fetch.
 * `font-display: swap` is set on every @font-face in the stylesheet.
 */
export function PretendardStylesheet() {
  return (
    <>
      <link rel="preload" href={HREF} as="style" />
      <noscript>
        <link rel="stylesheet" href={HREF} />
      </noscript>
    </>
  );
}
