/** Shared brand mark: yellow sparkle on transparent bg. Optimized WebP @ 160px. */
export function BrandMark({
  size = 80,
  className = "",
  /** Override corner radius; unused for transparent sparkle (kept for call-site compat). */
  rounded,
  /** Above-the-fold marks (login / splash) should set priority. */
  priority = false,
}: {
  size?: number;
  className?: string;
  rounded?: number | string;
  priority?: boolean;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static 160px WebP; skip next/image srcset bloat
    <img
      src="/icons/brand-maeil-qt.webp"
      alt=""
      width={size}
      height={size}
      className={`shrink-0 object-contain shadow-none ${className}`}
      style={{
        width: size,
        height: size,
        // Keep radius prop harmless if a call site still passes it; transparent mark has no tile.
        borderRadius: rounded ?? 0,
      }}
      aria-hidden
      draggable={false}
      decoding={priority ? "sync" : "async"}
      fetchPriority={priority ? "high" : "auto"}
    />
  );
}
