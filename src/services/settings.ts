import { create } from 'zustand'
import type { ChatModel, ReasoningEffort } from './api/types.js'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'
import {
  BRAND_ICONS,
  BRAND_TEXT_LIMIT,
  DEFAULT_BRAND_ICON,
  DEFAULT_BRAND_TEXT,
  type BrandIcon,
} from '../app/brand.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认使用像素猫头主题 */
export type ThemePreference = 'pixel' | 'cyber' | 'light' | 'dark' | 'system'

const THEME_PREFERENCES: readonly ThemePreference[] = [
  'pixel',
  'cyber',
  'light',
  'dark',
  'system',
]

/** 刷新页面时自定义分组的展开策略。 */
export type GroupCollapseMode = 'expanded' | 'collapsed' | 'remember'

/** 界面字体选项；default 跟随当前主题自带字体。 */
export type FontFamilyPreference = 'default' | 'lxgw' | 'stkaiti' | 'yahei'

const FONT_FAMILIES: readonly FontFamilyPreference[] = ['default', 'lxgw', 'stkaiti', 'yahei']

export const FONT_FAMILY_STACKS: Record<FontFamilyPreference, string | null> = {
  default: null,
  lxgw: "'LXGW WenKai', 'LXGW WenKai Screen', '霞鹜文楷', 'KaiTi', '楷体', 'STKaiti', serif",
  stkaiti: "'STKaiti', '华文楷体', 'Kaiti SC', 'KaiTi', '楷体', serif",
  yahei: "'Microsoft YaHei', '微软雅黑', 'PingFang SC', 'Hiragino Sans GB', sans-serif",
}

const GROUP_COLLAPSE_MODES: readonly GroupCollapseMode[] = ['expanded', 'collapsed', 'remember']

export const MODELS: readonly ChatModel[] = ['deepseek-flash', 'deepseek-v4-pro']

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['none', 'low', 'high', 'max']

/** 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、模型参数、智能搜索开关、侧边栏与大纲状态 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  model: ChatModel
  reasoningEffort: ReasoningEffort
  maxTokens: number | null
  temperature: number | null
  search: boolean
  siderCollapsed: boolean
  siderWidth: number
  outlineEnabled: boolean
  outlineDefaultCollapsed: boolean
  outlineWidth: number
  sessionInfoVisible: boolean
  groupCollapseMode: GroupCollapseMode
  collapsedGroupIds: string[]
  brandIcon: BrandIcon
  brandText: string
  fontFamily: FontFamilyPreference
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  model: 'chat-demo:model',
  reasoningEffort: 'chat-demo:reasoning-effort',
  maxTokens: 'chat-demo:max-tokens',
  temperature: 'chat-demo:temperature',
  /** 旧版的深度思考开关，仅用于迁移默认思考强度。 */
  legacyThinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  siderWidth: 'chat-demo:sider-width',
  outlineEnabled: 'chat-demo:outline-enabled',
  outlineDefaultCollapsed: 'chat-demo:outline-default-collapsed',
  outlineWidth: 'chat-demo:outline-width',
  sessionInfoVisible: 'chat-demo:session-info-visible',
  groupCollapseMode: 'chat-demo:group-collapse-mode',
  collapsedGroupIds: 'chat-demo:collapsed-group-ids',
  brandIcon: 'chat-demo:brand-icon',
  brandText: 'chat-demo:brand-text',
  fontFamily: 'chat-demo:font-family',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时使用像素猫头主题 */
const initialThemePreference = (): ThemePreference =>
  THEME_PREFERENCES.find((item) => item === read(KEYS.themePreference)) ?? 'pixel'

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const initialModel = (): ChatModel => {
  const saved = read(KEYS.model)
  return MODELS.find((model) => model === saved) ?? 'deepseek-flash'
}

/** 旧版只有 thinking 开关：开启过的用户默认高，否则关闭。 */
const initialReasoningEffort = (): ReasoningEffort => {
  const saved = read(KEYS.reasoningEffort)
  const effort = REASONING_EFFORTS.find((item) => item === saved)
  if (effort) {
    return effort
  }
  return read(KEYS.legacyThinking) === 'true' ? 'high' : 'none'
}

export const MAX_TOKENS_LIMIT = 393216
export const OUTLINE_WIDTH_DEFAULT = 212
export const OUTLINE_WIDTH_MIN = 180
export const OUTLINE_WIDTH_MAX = 480
export const SIDER_WIDTH_DEFAULT = 261
export const SIDER_WIDTH_MIN = 220
export const SIDER_WIDTH_MAX = 480

const initialOutlineWidth = (): number => {
  const value = Number(read(KEYS.outlineWidth))
  if (!Number.isFinite(value)) {
    return OUTLINE_WIDTH_DEFAULT
  }
  return Math.min(OUTLINE_WIDTH_MAX, Math.max(OUTLINE_WIDTH_MIN, Math.round(value)))
}

const initialSiderWidth = (): number => {
  const value = Number(read(KEYS.siderWidth))
  if (!Number.isFinite(value)) {
    return SIDER_WIDTH_DEFAULT
  }
  return Math.min(SIDER_WIDTH_MAX, Math.max(SIDER_WIDTH_MIN, Math.round(value)))
}

const readInteger = (key: string, min: number, max: number): number | null => {
  const raw = read(key)
  if (raw === null || raw.trim() === '') {
    return null
  }
  const value = Number(raw)
  return Number.isInteger(value) && value >= min && value <= max ? value : null
}

const readTemperature = (): number | null => {
  const raw = read(KEYS.temperature)
  if (raw === null || raw.trim() === '') {
    return null
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 && value <= 2 ? value : null
}

const initialGroupCollapseMode = (): GroupCollapseMode => {
  const saved = read(KEYS.groupCollapseMode)
  return GROUP_COLLAPSE_MODES.find((mode) => mode === saved) ?? 'expanded'
}

const initialCollapsedGroupIds = (): string[] => {
  try {
    const parsed: unknown = JSON.parse(read(KEYS.collapsedGroupIds) ?? '[]')
    if (!Array.isArray(parsed)) {
      return []
    }
    return Array.from(new Set(parsed.filter((id): id is string => typeof id === 'string')))
  } catch {
    return []
  }
}

const initialBrandIcon = (): BrandIcon =>
  BRAND_ICONS.find((icon) => icon === read(KEYS.brandIcon)) ?? DEFAULT_BRAND_ICON

const initialBrandText = (): string =>
  (read(KEYS.brandText) ?? DEFAULT_BRAND_TEXT).slice(0, BRAND_TEXT_LIMIT)

const initialFontFamily = (): FontFamilyPreference =>
  FONT_FAMILIES.find((font) => font === read(KEYS.fontFamily)) ?? 'default'

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  model: initialModel(),
  reasoningEffort: initialReasoningEffort(),
  maxTokens: readInteger(KEYS.maxTokens, 1, MAX_TOKENS_LIMIT),
  temperature: readTemperature(),
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  siderWidth: initialSiderWidth(),
  outlineEnabled: read(KEYS.outlineEnabled) !== 'false',
  outlineDefaultCollapsed: read(KEYS.outlineDefaultCollapsed) === 'true',
  outlineWidth: initialOutlineWidth(),
  sessionInfoVisible: read(KEYS.sessionInfoVisible) !== 'false',
  groupCollapseMode: initialGroupCollapseMode(),
  collapsedGroupIds: initialCollapsedGroupIds(),
  brandIcon: initialBrandIcon(),
  brandText: initialBrandText(),
  fontFamily: initialFontFamily(),
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  if (!THEME_PREFERENCES.includes(themePreference)) {
    return
  }
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setModel = (model: ChatModel) => {
  write(KEYS.model, model)
  useSettings.setState({ model })
}

export const setReasoningEffort = (reasoningEffort: ReasoningEffort) => {
  write(KEYS.reasoningEffort, reasoningEffort)
  useSettings.setState({ reasoningEffort })
}

export const setMaxTokens = (maxTokens: number | null) => {
  if (
    maxTokens !== null &&
    (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS_LIMIT)
  ) {
    return
  }
  write(KEYS.maxTokens, maxTokens === null ? null : String(maxTokens))
  useSettings.setState({ maxTokens })
}

export const setTemperature = (temperature: number | null) => {
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    return
  }
  write(KEYS.temperature, temperature === null ? null : String(temperature))
  useSettings.setState({ temperature })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setOutlineWidth = (outlineWidth: number) => {
  const next = Math.min(
    OUTLINE_WIDTH_MAX,
    Math.max(
      OUTLINE_WIDTH_MIN,
      Math.round(Number.isFinite(outlineWidth) ? outlineWidth : OUTLINE_WIDTH_DEFAULT)
    )
  )
  write(KEYS.outlineWidth, String(next))
  useSettings.setState({ outlineWidth: next })
}

export const setSiderWidth = (siderWidth: number) => {
  const next = Math.min(
    SIDER_WIDTH_MAX,
    Math.max(SIDER_WIDTH_MIN, Math.round(Number.isFinite(siderWidth) ? siderWidth : SIDER_WIDTH_DEFAULT))
  )
  write(KEYS.siderWidth, String(next))
  useSettings.setState({ siderWidth: next })
}

export const setOutlineEnabled = (outlineEnabled: boolean) => {
  write(KEYS.outlineEnabled, String(outlineEnabled))
  useSettings.setState({ outlineEnabled })
}

export const setOutlineDefaultCollapsed = (outlineDefaultCollapsed: boolean) => {
  write(KEYS.outlineDefaultCollapsed, String(outlineDefaultCollapsed))
  useSettings.setState({ outlineDefaultCollapsed })
}

export const setSessionInfoVisible = (sessionInfoVisible: boolean) => {
  write(KEYS.sessionInfoVisible, String(sessionInfoVisible))
  useSettings.setState({ sessionInfoVisible })
}

export const setGroupCollapseMode = (groupCollapseMode: GroupCollapseMode) => {
  if (!GROUP_COLLAPSE_MODES.includes(groupCollapseMode)) {
    return
  }
  write(KEYS.groupCollapseMode, groupCollapseMode)
  useSettings.setState({ groupCollapseMode })
}

/** 仅“记住最后状态”模式会调用，记录单个分组最后一次是收起还是展开。 */
export const setGroupCollapsed = (groupId: string, collapsed: boolean) => {
  const current = useSettings.getState().collapsedGroupIds
  const next = collapsed
    ? Array.from(new Set([...current, groupId]))
    : current.filter((id) => id !== groupId)
  write(KEYS.collapsedGroupIds, JSON.stringify(next))
  useSettings.setState({ collapsedGroupIds: next })
}

export const setBrandIcon = (brandIcon: BrandIcon) => {
  if (!BRAND_ICONS.includes(brandIcon)) {
    return
  }
  write(KEYS.brandIcon, brandIcon)
  useSettings.setState({ brandIcon })
}

/** 允许暂时留空；侧边栏和标签页会回退到 appName。 */
export const setBrandText = (brandText: string) => {
  const next = brandText.slice(0, BRAND_TEXT_LIMIT)
  write(KEYS.brandText, next)
  useSettings.setState({ brandText: next })
}

export const setFontFamily = (fontFamily: FontFamilyPreference) => {
  if (!FONT_FAMILIES.includes(fontFamily)) {
    return
  }
  write(KEYS.fontFamily, fontFamily)
  useSettings.setState({ fontFamily })
}
