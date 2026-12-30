/** 左侧标题栏的可配置品牌信息。 */

export type BrandIcon =
  | 'cat'
  | 'rocket'
  | 'leaf'
  | 'star'
  | 'moon'
  | 'flame'
  | 'orbit'
  | 'cube'

export const BRAND_ICONS: readonly BrandIcon[] = [
  'cat',
  'rocket',
  'leaf',
  'star',
  'moon',
  'flame',
  'orbit',
  'cube',
]

export type BrandColorId =
  | 'auto'
  | 'ink'
  | 'terracotta'
  | 'sage'
  | 'ocean'
  | 'violet'
  | 'rose'
  | 'amber'
  | 'slate'

export type BrandColor = {
  id: BrandColorId
  value: string
}

/** auto 跟随当前主题品牌色，其余颜色在深浅主题下都保持可读。 */
export const BRAND_COLORS: readonly BrandColor[] = [
  { id: 'auto', value: 'var(--dsw-alias-brand-primary)' },
  { id: 'ink', value: 'var(--brand-title-ink)' },
  { id: 'terracotta', value: 'var(--brand-title-terracotta)' },
  { id: 'sage', value: 'var(--brand-title-sage)' },
  { id: 'ocean', value: 'var(--brand-title-ocean)' },
  { id: 'violet', value: 'var(--brand-title-violet)' },
  { id: 'rose', value: 'var(--brand-title-rose)' },
  { id: 'amber', value: 'var(--brand-title-amber)' },
  { id: 'slate', value: 'var(--brand-title-slate)' },
]

export const DEFAULT_BRAND_ICON: BrandIcon = 'cat'
export const DEFAULT_BRAND_TEXT = 'bosimaoyou'
export const DEFAULT_BRAND_COLOR: BrandColorId = 'auto'
export const BRAND_TEXT_LIMIT = 32

export const brandColorValue = (id: BrandColorId): string =>
  BRAND_COLORS.find((color) => color.id === id)?.value ?? BRAND_COLORS[0].value
