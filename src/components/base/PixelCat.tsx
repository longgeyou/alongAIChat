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

/** 优雅猫剪影图标：用于主题选择「优雅猫」，颜色接近像素猫头主色。 */
export const ElegantCat = ({ size = 20 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    <g fill="#e8a05c">
      <circle cx="16.4" cy="6.1" r="2.45" />
      <path d="M14.55 5.15 14.7 2.25 16.9 4.25Z" />
      <path d="M17.45 4.15 19.45 2.8 19.8 5.35Z" />
      <path d="M14.8 7.5c-2.8.1-5 2.1-6.1 5.1-1 2.7-1.4 5.4-.2 7.1.4.6 1 1 1.8 1h4.5c-1.1-.7-1.8-1.9-1.9-3.4-.1-1.8.4-3.5 1.4-5 .7-1.1 1.2-2.4 1.3-3.8-.2-.6-.5-1-.8-1Z" />
      <path d="M14.8 8c1.5.2 2.5 1.5 2.5 3.2 0 1.6-.4 3.4-.3 5.2.1 1.3.5 2.2 1 2.8.3.4.2.8-.4.8h-1.9c-.4 0-.6-.2-.7-.6-.2-.8-.3-1.8-.3-2.9 0-2.3-.3-4.6-.9-6.5-.2-.7-.4-1.3 0-2Z" />
    </g>
    <path
      d="M7.8 19.6C5.3 20.2 3.2 19.7 2.6 18.4"
      stroke="#e8a05c"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  </svg>
)

