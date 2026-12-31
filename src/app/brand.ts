/** 左侧标题栏的可配置品牌信息；图标决定引用它的主题色。 */

export type BrandIcon =
  | 'cat'
  | 'apple'
  | 'orange'
  | 'banana'
  | 'avocado'
  | 'blueberry'
  | 'grape'
  | 'peach'

export const BRAND_ICONS: readonly BrandIcon[] = [
  'cat',
  'apple',
  'orange',
  'banana',
  'avocado',
  'blueberry',
  'grape',
  'peach',
]

/** 图标主体颜色，选中的图标用它确定界面主题色。 */
export const BRAND_ICON_COLORS: Record<BrandIcon, string> = {
  cat: '#e8a05c',
  apple: '#e5484d',
  orange: '#f97316',
  banana: '#e2a400',
  avocado: '#65a30d',
  blueberry: '#4f6ef7',
  grape: '#8b5cf6',
  peach: '#ec4899',
}

export const DEFAULT_BRAND_ICON: BrandIcon = 'cat'
export const DEFAULT_BRAND_TEXT = 'bosimaoyou'
export const BRAND_TEXT_LIMIT = 32

export const brandIconColor = (icon: BrandIcon): string =>
  BRAND_ICON_COLORS[icon] ?? BRAND_ICON_COLORS[DEFAULT_BRAND_ICON]
