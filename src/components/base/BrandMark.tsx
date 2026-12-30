import type { ReactNode } from 'react'
import type { BrandIcon } from '../../app/brand.js'
import { PixelCat } from './PixelCat.js'

const Mark = ({ size, children }: { size: number; children: ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    {children}
  </svg>
)

/** 侧边栏标题标志；猫头沿用像素猫，其余为同尺寸线性图标。 */
export const BrandMark = ({ icon, size = 22 }: { icon: BrandIcon; size?: number }) => {
  switch (icon) {
    case 'rocket':
      return (
        <Mark size={size}>
          <path d="M12 2.8c2.9 2.1 4.2 5 4.2 8.2v3.4l-2.2 2.2H10L7.8 14.4V11c0-3.2 1.3-6.1 4.2-8.2Z" />
          <circle cx="12" cy="9.6" r="1.5" />
          <path d="M8 14.5 5.8 17v3l2.8-1.4M16 14.5 18.2 17v3l-2.8-1.4" />
          <path d="M10.3 20.2c.5 1 1.1 1.5 1.7 1.5s1.2-.5 1.7-1.5" />
        </Mark>
      )
    case 'leaf':
      return (
        <Mark size={size}>
          <path d="M20 4C11.5 4 5 7.5 5 13.5A5.5 5.5 0 0 0 10.5 19C16.5 19 20 12.5 20 4Z" />
          <path d="M5.5 19.5C7.5 12.5 11.5 8.5 18 6" />
        </Mark>
      )
    case 'star':
      return (
        <Mark size={size}>
          <path d="m12 3 2.7 5.5 6 .9-4.35 4.25L17.4 20 12 16.9 6.6 20l1.05-6.35L3.3 9.4l6-.9L12 3Z" />
        </Mark>
      )
    case 'moon':
      return (
        <Mark size={size}>
          <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.6 8.6 0 1 0 10.7 10.7Z" />
        </Mark>
      )
    case 'flame':
      return (
        <Mark size={size}>
          <path d="M12.5 3c.7 3.4 4.5 4.9 4.5 9a5 5 0 0 1-10 0c0-2 1.1-3.3 2.5-5 .1 1.6 1 2.6 2 2.6.3-2.7-.6-4.7 1-6.6Z" />
        </Mark>
      )
    case 'orbit':
      return (
        <Mark size={size}>
          <circle cx="12" cy="12" r="3.2" />
          <ellipse cx="12" cy="12" rx="9" ry="4.2" transform="rotate(-28 12 12)" />
          <circle cx="19.2" cy="7.6" r="1.2" fill="currentColor" stroke="none" />
        </Mark>
      )
    case 'cube':
      return (
        <Mark size={size}>
          <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
          <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
        </Mark>
      )
    case 'cat':
    default:
      return <PixelCat size={size} />
  }
}
