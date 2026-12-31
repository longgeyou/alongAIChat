import { useSyncExternalStore } from 'react'
import { brandIconColor, type BrandIcon } from './brand.js'
import { useSettings, type ThemePreference } from '../services/settings.js'

export type Theme = 'light' | 'dark'

const query = window.matchMedia('(prefers-color-scheme: dark)')

const subscribeOsTheme = (listener: () => void) => {
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

const getOsTheme = (): Theme => (query.matches ? 'dark' : 'light')

const resolveTheme = (preference: ThemePreference, osTheme: Theme): Theme => {
  if (preference === 'system') {
    return osTheme
  }
  if (preference === 'pixel') {
    return 'light'
  }
  if (preference === 'cyber') {
    return 'dark'
  }
  return preference
}

/** 当前实际生效的深浅色：手动选择优先，「跟随系统」时取系统设置 */
export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(preference, osTheme)
}

const syncPageBackground = () => {
  const backgroundColor = getComputedStyle(document.body).backgroundColor
  document.documentElement.style.backgroundColor = backgroundColor
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', backgroundColor)
}

/** 同步页面主题、根画布背景和支持 theme-color 的浏览器栏。 */
const applyTheme = (theme: Theme, preference: ThemePreference) => {
  const body = document.body
  // 主题切换帧禁用过渡，使页面颜色同步更新
  body.classList.add('change-theme')
  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  body.classList.toggle('pixel', preference === 'pixel')
  body.classList.toggle('cyber', preference === 'cyber')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }
  document.documentElement.style.colorScheme = theme
  // 首次背景色同步在样式表加载完成后执行，适配 WebKit 的 defer 脚本执行顺序。
  if (document.readyState === 'complete') {
    syncPageBackground()
  }
  setTimeout(() => {
    body.classList.remove('change-theme')
  }, 0)
}

let appliedTheme: Theme | null = null
let appliedPreference: ThemePreference | null = null

const syncTheme = () => {
  const preference = useSettings.getState().themePreference
  const theme = resolveTheme(preference, getOsTheme())
  if (theme !== appliedTheme || preference !== appliedPreference) {
    appliedTheme = theme
    appliedPreference = preference
    applyTheme(theme, preference)
  }
}

/** 首屏渲染前同步应用一次，之后随主题设置与系统深浅色变化更新 */
export const setupTheme = () => {
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener('load', syncPageBackground, { once: true })
  }
  query.addEventListener('change', syncTheme)
  useSettings.subscribe(syncTheme)
}


type Hsl = { h: number; s: number; l: number }

const hexToRgb = (hex: string): [number, number, number] => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value
  const num = Number.parseInt(full, 16)
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255]
}

const rgbToHsl = ([r, g, b]: [number, number, number]): Hsl => {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) {
    return { h: 0, s: 0, l }
  }
  const delta = max - min
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let h = 0
  if (max === rn) {
    h = (gn - bn) / delta + (gn < bn ? 6 : 0)
  } else if (max === gn) {
    h = (bn - rn) / delta + 2
  } else {
    h = (rn - gn) / delta + 4
  }
  return { h: h / 6, s, l }
}

const hslToHex = ({ h, s, l }: Hsl): string => {
  const hue2rgb = (p: number, q: number, t: number) => {
    let value = t
    if (value < 0) {
      value += 1
    }
    if (value > 1) {
      value -= 1
    }
    if (value < 1 / 6) {
      return p + (q - p) * 6 * value
    }
    if (value < 1 / 2) {
      return q
    }
    if (value < 2 / 3) {
      return p + (q - p) * (2 / 3 - value) * 6
    }
    return p
  }
  if (s === 0) {
    const v = Math.round(l * 255)
    return `#${[v, v, v].map((x) => x.toString(16).padStart(2, '0')).join('')}`
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return `#${[
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')}`
}

const mixHex = (a: string, b: string, weightB: number): string => {
  const ra = hexToRgb(a)
  const rb = hexToRgb(b)
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round(ra[i] * (1 - weightB) + rb[i] * weightB)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`
}

const rgba = (hex: string, alpha: number): string => {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const clampLightness = (hex: string, minL: number, maxL: number): string => {
  const hsl = rgbToHsl(hexToRgb(hex))
  return hslToHex({ ...hsl, l: Math.min(maxL, Math.max(minL, hsl.l)) })
}

/** 依据所选图标主体颜色生成界面主题色变量，并写入 body。 */
export const applyBrandThemeColor = (icon: BrandIcon, dark: boolean) => {
  const main = brandIconColor(icon)
  const primary = clampLightness(main, dark ? 0.62 : 0, dark ? 0.74 : 0.56)
  const text = clampLightness(main, dark ? 0.72 : 0, dark ? 0.82 : 0.46)
  const hover = clampLightness(main, dark ? 0.55 : 0, dark ? 0.66 : 0.47)
  const invert = dark ? clampLightness(main, 0.78, 0.86) : primary
  const activeAccent = dark ? rgba(main, 0.28) : mixHex(main, '#ffffff', 0.82)
  const bubble = dark ? rgba(main, 0.16) : mixHex(main, '#ffffff', 0.9)
  const ghostBorder = dark ? rgba(main, 0.55) : mixHex(main, '#ffffff', 0.55)
  const ghostFill = dark ? rgba(main, 0.18) : mixHex(main, '#ffffff', 0.9)
  const ghostHover = dark ? rgba(main, 0.28) : mixHex(main, '#ffffff', 0.8)
  const style = document.body.style
  style.setProperty('--dsw-alias-brand-primary', primary)
  style.setProperty('--dsw-alias-brand-primary-invert', invert)
  style.setProperty('--dsw-alias-brand-text', text)
  style.setProperty('--dsw-alias-button-primary-fill', primary)
  style.setProperty('--dsw-alias-button-primary-hover', hover)
  style.setProperty('--dsw-alias-button-ghost-active-border', ghostBorder)
  style.setProperty('--dsw-alias-button-ghost-active-fill', ghostFill)
  style.setProperty('--dsw-alias-button-ghost-active-hover', ghostHover)
  style.setProperty('--dsw-specific-sidebar-nav-item-active-accent', activeAccent)
  style.setProperty('--dsw-specific-bubble', bubble)
}
