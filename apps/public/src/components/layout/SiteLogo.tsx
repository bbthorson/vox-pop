/**
 * The Vox Pop mark, drawn inline so a skin can recolour it. Without a skin the
 * fallbacks below are `public/favicon.svg` exactly; `skinCss` in
 * `@vox-pop/design-tokens/skins` sets the variables. Keep the shapes in step
 * with the favicon: a skin changes the logo's colours, never its dots.
 */
export function SiteLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={32} height={32} className={className} aria-hidden="true">
      <rect width="64" height="64" rx="14" style={{ fill: 'var(--logo-tile, #d13610)' }} />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="12.5"
        fill="none"
        strokeWidth="3"
        style={{ stroke: 'var(--logo-edge, transparent)' }}
      />
      <circle cx="32" cy="19" r="10" style={{ fill: 'var(--logo-dots, white)' }} />
      <circle cx="32" cy="45" r="8" fill="none" strokeWidth="4" style={{ stroke: 'var(--logo-dots, white)' }} />
    </svg>
  );
}
