/** 16x16 像素猫头；颜色由主题变量提供，保证桌面图标与品牌标题一致。 */
export const PixelCat = ({ size = 20 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    aria-hidden="true"
    shapeRendering="crispEdges"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <path
      d="M2 2h3v3H2V2Zm9 0h3v3h-3V2Z"
      fill="var(--pixel-cat-fur)"
      stroke="var(--pixel-cat-ink)"
      strokeWidth="1.5"
    />
    <path d="M3 3h1v1H3V3Zm9 0h1v1h-1V3Z" fill="var(--pixel-cat-nose)" />
    <rect
      x="2.5"
      y="4.5"
      width="11"
      height="9"
      rx="0.5"
      fill="var(--pixel-cat-fur)"
      stroke="var(--pixel-cat-ink)"
      strokeWidth="1.5"
    />
    <rect x="5" y="7" width="2" height="2" fill="var(--pixel-cat-ink)" />
    <rect x="9" y="7" width="2" height="2" fill="var(--pixel-cat-ink)" />
    <rect x="5.5" y="7.5" width="1" height="1" fill="var(--pixel-cat-eye)" />
    <rect x="9.5" y="7.5" width="1" height="1" fill="var(--pixel-cat-eye)" />
    <rect x="6" y="10" width="4" height="2" fill="var(--pixel-cat-muzzle)" />
    <rect x="7" y="10" width="2" height="1" fill="var(--pixel-cat-nose)" />
    <path
      d="M1 9.5h4M1 11.5h4M11 9.5h4M11 11.5h4"
      stroke="var(--pixel-cat-ink)"
      strokeWidth="1"
      strokeLinecap="square"
    />
  </svg>
)
