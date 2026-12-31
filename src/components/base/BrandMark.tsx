import type { ReactNode } from 'react'
import type { BrandIcon } from '../../app/brand.js'
import { ElegantCat } from './PixelCat.js'

const Fruit = ({ size, children }: { size: number; children: ReactNode }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    style={{ display: 'block', flexShrink: 0 }}
  >
    {children}
  </svg>
)

/** 侧边栏标题标志：不使用描边的猫图标与七种彩色水果图标。 */
export const BrandMark = ({ icon, size = 22 }: { icon: BrandIcon; size?: number }) => {
  switch (icon) {
    case 'apple':
      return (
        <Fruit size={size}>
          <path
            d="M12 7.3c-1.7-1.4-4.7-.7-5.8 1.4-1.3 2.4-.6 6.2 1.2 8.5.9 1.2 2.1 1.9 3.3 1.9.6 0 1-.3 1.3-.5.3.2.7.5 1.3.5 1.2 0 2.4-.7 3.3-1.9 1.8-2.3 2.5-6.1 1.2-8.5-1.1-2.1-4.1-2.8-5.8-1.4Z"
            fill="#e5484d"
          />
          <path d="M12 7.2c0-2 .8-3.4 2.8-4" stroke="#7c4a2d" strokeWidth="1.4" strokeLinecap="round" />
          <path
            d="M13.2 5.2c1.5-1.6 3.2-1.6 3.9-1.4.1.9-.4 2.5-2.1 3-.8.2-1.5.1-2.1-.2"
            fill="#4caf50"
          />
        </Fruit>
      )
    case 'orange':
      return (
        <Fruit size={size}>
          <circle cx="12" cy="13.2" r="6.7" fill="#f97316" />
          <circle cx="10.4" cy="11.4" r="2.2" fill="#fdba74" opacity="0.65" />
          <path d="M12 6.2c0-1.5.6-2.4 1.8-3" stroke="#7c4a2d" strokeWidth="1.4" strokeLinecap="round" />
          <path
            d="M13.1 4.3c1.5-1.2 3-.9 3.7-.7.1.8-.5 2.1-2.1 2.5-.6.1-1.2.1-1.7-.1"
            fill="#4caf50"
          />
        </Fruit>
      )
    case 'banana':
      return (
        <Fruit size={size}>
          <path
            d="M5.2 5.2c.2 3 .9 5.7 2.8 7.9 1.9 2.2 4.4 3.4 7.5 3.8 1.6.2 3-.1 3.8-.5.5-.2.6-.8.2-1.2-.9-.9-1.2-2-1.3-3.1-2 .6-4 .2-5.7-1.1-1.8-1.3-2.9-3.3-3.3-5.7-.1-.6-.8-.8-1.3-.4l-2.7.3Z"
            fill="#e2a400"
            stroke="#b98600"
            strokeWidth="0.8"
            strokeLinejoin="round"
          />
          <path d="M5.6 4.4c-.2-.6.2-1.2.8-1.3.6-.1 1.1.2 1.3.8l.2.9-1.7.5-.6-.9Z" fill="#8a6a2f" />
        </Fruit>
      )
    case 'avocado':
      return (
        <Fruit size={size}>
          <path
            d="M12 3.2c3.1 0 5.7 3.2 5.7 7.4 0 4.4-2.3 8.5-5.7 8.5s-5.7-4.1-5.7-8.5c0-4.2 2.6-7.4 5.7-7.4Z"
            fill="#65a30d"
          />
          <path
            d="M12 5c2.2 0 4.1 2.4 4.1 5.6 0 3.3-1.7 6.5-4.1 6.5s-4.1-3.2-4.1-6.5C7.9 7.4 9.8 5 12 5Z"
            fill="#a3e635"
          />
          <circle cx="12" cy="13.8" r="2.6" fill="#92400e" />
          <circle cx="11.3" cy="13.1" r="0.8" fill="#b45309" opacity="0.7" />
        </Fruit>
      )
    case 'blueberry':
      return (
        <Fruit size={size}>
          <circle cx="8.8" cy="13.2" r="4.1" fill="#4f6ef7" />
          <circle cx="15.2" cy="13.2" r="4.1" fill="#3b5cf6" />
          <circle cx="12" cy="9.4" r="3.8" fill="#6085ff" />
          <path
            d="M12 5.8l.9 1.7 1.9-.4-.9 1.7 1.2 1.4-1.9.2M12 5.8l-.9 1.7-1.9-.4.9 1.7-1.2 1.4 1.9.2"
            stroke="#4caf50"
            strokeWidth="1.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Fruit>
      )
    case 'grape':
      return (
        <Fruit size={size}>
          <path d="M12 6.5c0-2 .8-3.2 2.4-3.8" stroke="#65a30d" strokeWidth="1.4" strokeLinecap="round" />
          <path
            d="M13.2 5.4c1.4-1.4 3-1.4 3.7-1.2.1.8-.4 2.2-2 2.7-.7.2-1.4.1-1.9-.2"
            fill="#65a30d"
          />
          <circle cx="9" cy="9.5" r="2.2" fill="#8b5cf6" />
          <circle cx="12" cy="8.5" r="2.2" fill="#7c3aed" />
          <circle cx="15" cy="9.8" r="2.2" fill="#8b5cf6" />
          <circle cx="9.8" cy="12.5" r="2.2" fill="#7c3aed" />
          <circle cx="12.4" cy="11.8" r="2.2" fill="#8b5cf6" />
          <circle cx="14.8" cy="13" r="2.2" fill="#7c3aed" />
          <circle cx="10.8" cy="15.4" r="2.2" fill="#8b5cf6" />
          <circle cx="13.6" cy="15.8" r="2.2" fill="#7c3aed" />
          <circle cx="12.3" cy="18.5" r="2.2" fill="#8b5cf6" />
        </Fruit>
      )
    case 'peach':
      return (
        <Fruit size={size}>
          <path
            d="M12 6.4c-2.1-1.7-5.4-.8-6.5 1.8-1 2.7.2 6.4 2.7 8.5 1.4 1.2 2.7 1.8 3.8 1.8s2.4-.6 3.8-1.8c2.5-2.1 3.7-5.8 2.7-8.5-1.1-2.6-4.4-3.5-6.5-1.8Z"
            fill="#ec4899"
          />
          <path d="M12 6.4c0-1.8.7-3.1 2.3-3.8" stroke="#7c4a2d" strokeWidth="1.3" strokeLinecap="round" />
          <path
            d="M13.2 4.8c1.5-1.5 3.2-1.4 3.9-1.2.1.8-.4 2.3-2 2.8-.8.2-1.5.1-2-.2"
            fill="#65a30d"
          />
          <path d="M12 6.8c-.8 2.6-.8 6.2 0 9.5" stroke="#db2777" strokeWidth="1" strokeLinecap="round" opacity="0.55" />
        </Fruit>
      )
    case 'cat':
    default:
      return <ElegantCat size={size} />
  }
}
