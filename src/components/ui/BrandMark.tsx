/** Shared brand mark: yellow sparkle on #FFFFFF. Optimized WebP @ 160px. */
export function BrandMark({
  size = 80,
  className = "",
  /** Override corner radius; default uses `--radius-brand` (28px). */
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
      className={`shrink-0 object-cover shadow-none ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: rounded ?? "var(--radius-brand)",
        /* White tile needs a hairline so it still reads on white page/splash bg */
        border: "1px solid #e5eaf0",
        boxSizing: "border-box",
      }}
      aria-hidden
      draggable={false}
      decoding={priority ? "sync" : "async"}
      fetchPriority={priority ? "high" : "auto"}
    />
  );
}
