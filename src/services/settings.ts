import { create } from 'zustand'
import type { ChatModel, ReasoningEffort } from './api/types.js'
import type { TtsVoice } from './api/speech.js'
import { apiJson } from './backend.js'
import { recordOllamaModelUse } from './ollamaRecent.js'
import { normalizeLocation, type UserLocation } from './location.js'
import {
  BRAND_ICONS,
  BRAND_TEXT_LIMIT,
  DEFAULT_BRAND_ICON,
  DEFAULT_BRAND_TEXT,
  type BrandIcon,
} from '../app/brand.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认使用优雅猫主题（沿用 pixel 作为存储标识） */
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

/** 当前用于新对话的模型厂商：两套配置、参数互不混用。 */
export type ModelProvider = 'deepseek' | 'ollama'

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

/** 应用设置：全部保存到后端 SQLite（settings 表），不再写浏览器本地存储 */
export type Settings = {
  /** 后端返回的掩码（如 sk-••••••7a3f），真实 Key 只保存在后端 */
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
  provider: ModelProvider
  ollamaModel: string
  ollamaThink: boolean
  /** Ollama 本地模型功能是否已禁用（由后端 ollama 配置统一控制） */
  ollamaDisabled: boolean
  /** Ollama 文件读取工具是否启用 */
  ollamaFileToolEnabled: boolean
  /** Ollama 联网搜索工具是否启用（由后端 ollama 配置统一控制） */
  ollamaWebSearchEnabled: boolean
  /** DeepSeek 云端模型是否已禁用（由后端 deepseek 配置统一控制） */
  deepseekDisabled: boolean
}

export const MAX_TOKENS_LIMIT = 393216
export const OUTLINE_WIDTH_DEFAULT = 212
export const OUTLINE_WIDTH_MIN = 180
export const OUTLINE_WIDTH_MAX = 480
export const SIDER_WIDTH_DEFAULT = 261
export const SIDER_WIDTH_MIN = 220
export const SIDER_WIDTH_MAX = 480

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const defaultSettings = (): Settings => ({
  apiKey: null,
  locale: isChineseBrowser() ? 'zh-CN' : 'en-US',
  location: null,
  themePreference: 'pixel',
  ttsVoice: 'stella',
  model: 'deepseek-flash',
  reasoningEffort: 'none',
  maxTokens: null,
  temperature: null,
  search: false,
  siderCollapsed: false,
  siderWidth: SIDER_WIDTH_DEFAULT,
  outlineEnabled: true,
  outlineDefaultCollapsed: false,
  outlineWidth: OUTLINE_WIDTH_DEFAULT,
  sessionInfoVisible: true,
  groupCollapseMode: 'expanded',
  collapsedGroupIds: [],
  brandIcon: DEFAULT_BRAND_ICON,
  brandText: DEFAULT_BRAND_TEXT,
  fontFamily: 'default',
  provider: 'deepseek',
  ollamaModel: '',
  ollamaThink: false,
  ollamaDisabled: false,
  ollamaFileToolEnabled: true,
  ollamaWebSearchEnabled: false,
  deepseekDisabled: false,
})

export const useSettings = create<Settings>(() => defaultSettings())

let pending: Record<string, unknown> = {}
let pendingTimer: ReturnType<typeof setTimeout> | null = null

const flushPending = () => {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
  if (Object.keys(pending).length === 0) {
    return
  }
  const body = pending
  pending = {}
  void apiJson('PATCH', '/api/settings', body).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('[settings] save failed', error)
  })
}

const persist = (partial: Partial<Record<keyof Settings, unknown>>) => {
  pending = { ...pending, ...partial }
  if (pendingTimer === null) {
    pendingTimer = setTimeout(flushPending, 120)
  }
}

/** 用后端 bootstrap / settings 返回的数据填充设置状态。 */
export const hydrateSettings = (
  input: Record<string, unknown> | undefined,
  deepseek?: { configured: boolean; keyMasked: string; disabled?: boolean },
  ollama?: { disabled?: boolean; fileToolEnabled?: boolean; webSearchEnabled?: boolean }
) => {
  const base = defaultSettings()
  const next: Settings = { ...base }
  if (input) {
    const data = input
    if (data.locale === 'zh-CN' || data.locale === 'en-US') {
      next.locale = data.locale
    }
    if (THEME_PREFERENCES.includes(data.themePreference as ThemePreference)) {
      next.themePreference = data.themePreference as ThemePreference
    }
    next.location = normalizeLocation(data.location)
    if (data.ttsVoice === 'stella' || data.ttsVoice === 'tide') {
      next.ttsVoice = data.ttsVoice
    }
    if (MODELS.includes(data.model as ChatModel)) {
      next.model = data.model as ChatModel
    }
    if (REASONING_EFFORTS.includes(data.reasoningEffort as ReasoningEffort)) {
      next.reasoningEffort = data.reasoningEffort as ReasoningEffort
    }
    if (typeof data.maxTokens === 'number' && Number.isInteger(data.maxTokens)) {
      next.maxTokens = data.maxTokens
    } else if (data.maxTokens === null) {
      next.maxTokens = null
    }
    if (typeof data.temperature === 'number' && Number.isFinite(data.temperature)) {
      next.temperature = data.temperature
    } else if (data.temperature === null) {
      next.temperature = null
    }
    if (typeof data.search === 'boolean') {
      next.search = data.search
    }
    if (typeof data.siderCollapsed === 'boolean') {
      next.siderCollapsed = data.siderCollapsed
    }
    if (typeof data.siderWidth === 'number' && Number.isFinite(data.siderWidth)) {
      next.siderWidth = Math.min(SIDER_WIDTH_MAX, Math.max(SIDER_WIDTH_MIN, Math.round(data.siderWidth)))
    }
    if (typeof data.outlineEnabled === 'boolean') {
      next.outlineEnabled = data.outlineEnabled
    }
    if (typeof data.outlineDefaultCollapsed === 'boolean') {
      next.outlineDefaultCollapsed = data.outlineDefaultCollapsed
    }
    if (typeof data.outlineWidth === 'number' && Number.isFinite(data.outlineWidth)) {
      next.outlineWidth = Math.min(
        OUTLINE_WIDTH_MAX,
        Math.max(OUTLINE_WIDTH_MIN, Math.round(data.outlineWidth))
      )
    }
    if (typeof data.sessionInfoVisible === 'boolean') {
      next.sessionInfoVisible = data.sessionInfoVisible
    }
    if (GROUP_COLLAPSE_MODES.includes(data.groupCollapseMode as GroupCollapseMode)) {
      next.groupCollapseMode = data.groupCollapseMode as GroupCollapseMode
    }
    if (Array.isArray(data.collapsedGroupIds)) {
      next.collapsedGroupIds = data.collapsedGroupIds.filter((id): id is string => typeof id === 'string')
    }
    if (BRAND_ICONS.includes(data.brandIcon as BrandIcon)) {
      next.brandIcon = data.brandIcon as BrandIcon
    }
    if (typeof data.brandText === 'string') {
      next.brandText = data.brandText.slice(0, BRAND_TEXT_LIMIT)
    }
    if (FONT_FAMILIES.includes(data.fontFamily as FontFamilyPreference)) {
      next.fontFamily = data.fontFamily as FontFamilyPreference
    }
    if (data.provider === 'deepseek' || data.provider === 'ollama') {
      next.provider = data.provider
    }
    if (typeof data.ollamaModel === 'string') {
      next.ollamaModel = data.ollamaModel
    }
    if (typeof data.ollamaThink === 'boolean') {
      next.ollamaThink = data.ollamaThink
    }
  }
  if (ollama) {
    next.ollamaDisabled = ollama.disabled === true
    next.ollamaFileToolEnabled = ollama.fileToolEnabled !== false
    next.ollamaWebSearchEnabled = ollama.webSearchEnabled === true
    if (next.ollamaDisabled && next.provider === 'ollama') {
      next.provider = 'deepseek'
    }
  }
  if (deepseek) {
    next.apiKey = deepseek.configured ? deepseek.keyMasked || '*'.repeat(8) : null
    next.deepseekDisabled = deepseek.disabled === true
    if (next.deepseekDisabled && next.provider === 'deepseek' && !next.ollamaDisabled) {
      next.provider = 'ollama'
    }
  }
  useSettings.setState(next)
}

export const setLocale = (locale: Locale) => {
  useSettings.setState({ locale })
  persist({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  useSettings.setState({ location })
  persist({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  if (!THEME_PREFERENCES.includes(themePreference)) {
    return
  }
  useSettings.setState({ themePreference })
  persist({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  useSettings.setState({ ttsVoice })
  persist({ ttsVoice })
}

/** 把 API Key 保存到后端（加密存储）；null 表示清除。 */
export const setApiKey = async (apiKey: string | null): Promise<void> => {
  const config = await apiJson<{ configured: boolean; keyMasked: string }>(
    'PUT',
    '/api/deepseek/config',
    { apiKey: apiKey ?? '' }
  )
  useSettings.setState({ apiKey: config.configured ? config.keyMasked || '*'.repeat(8) : null })
}

export const setModel = (model: ChatModel) => {
  useSettings.setState({ model })
  persist({ model })
}

export const setProvider = (provider: ModelProvider) => {
  if (provider !== 'deepseek' && provider !== 'ollama') {
    return
  }
  const state = useSettings.getState()
  if (provider === 'ollama' && state.ollamaDisabled) {
    return
  }
  if (provider === 'deepseek' && state.deepseekDisabled) {
    return
  }
  useSettings.setState({ provider })
  persist({ provider })
}

/** 切换 DeepSeek 云端模型禁用状态；禁用时若当前用 DeepSeek 且 Ollama 可用则回退到 Ollama。 */
export const setDeepseekDisabled = (deepseekDisabled: boolean) => {
  const current = useSettings.getState()
  const fallback = deepseekDisabled && current.provider === 'deepseek' && !current.ollamaDisabled
  useSettings.setState({
    deepseekDisabled,
    ...(fallback ? { provider: 'ollama' as const } : {}),
  })
  if (fallback) {
    persist({ provider: 'ollama' })
  }
}

/** 切换 Ollama 文件读取工具（持久化由后端 ollama 配置负责）。 */
export const setOllamaFileToolEnabled = (ollamaFileToolEnabled: boolean) => {
  useSettings.setState({ ollamaFileToolEnabled })
}

/** 切换 Ollama 联网搜索工具（持久化由后端 ollama 配置负责）。 */
export const setOllamaWebSearchEnabled = (ollamaWebSearchEnabled: boolean) => {
  useSettings.setState({ ollamaWebSearchEnabled })
}

/** 切换 Ollama 本地功能禁用状态；禁用时同时把当前模型回退到 DeepSeek 并持久化。 */
export const setOllamaDisabled = (ollamaDisabled: boolean) => {
  const current = useSettings.getState()
  const fallbackProvider = ollamaDisabled && current.provider === 'ollama'
  useSettings.setState({
    ollamaDisabled,
    ...(fallbackProvider ? { provider: 'deepseek' as const } : {}),
  })
  if (fallbackProvider) {
    persist({ provider: 'deepseek' })
  }
}

export const setOllamaModel = (ollamaModel: string) => {
  useSettings.setState({ ollamaModel })
  persist({ ollamaModel })
  recordOllamaModelUse(ollamaModel)
}

export const setOllamaThink = (ollamaThink: boolean) => {
  useSettings.setState({ ollamaThink })
  persist({ ollamaThink })
}

export const setReasoningEffort = (reasoningEffort: ReasoningEffort) => {
  if (!REASONING_EFFORTS.includes(reasoningEffort)) {
    return
  }
  useSettings.setState({ reasoningEffort })
  persist({ reasoningEffort })
}

export const setMaxTokens = (maxTokens: number | null) => {
  if (
    maxTokens !== null &&
    (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS_LIMIT)
  ) {
    return
  }
  useSettings.setState({ maxTokens })
  persist({ maxTokens })
}

export const setTemperature = (temperature: number | null) => {
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    return
  }
  useSettings.setState({ temperature })
  persist({ temperature })
}

export const setSearch = (search: boolean) => {
  useSettings.setState({ search })
  persist({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  useSettings.setState({ siderCollapsed })
  persist({ siderCollapsed })
}

export const setOutlineWidth = (outlineWidth: number) => {
  const next = Math.min(
    OUTLINE_WIDTH_MAX,
    Math.max(
      OUTLINE_WIDTH_MIN,
      Math.round(Number.isFinite(outlineWidth) ? outlineWidth : OUTLINE_WIDTH_DEFAULT)
    )
  )
  useSettings.setState({ outlineWidth: next })
  persist({ outlineWidth: next })
}

export const setSiderWidth = (siderWidth: number) => {
  const next = Math.min(
    SIDER_WIDTH_MAX,
    Math.max(SIDER_WIDTH_MIN, Math.round(Number.isFinite(siderWidth) ? siderWidth : SIDER_WIDTH_DEFAULT))
  )
  useSettings.setState({ siderWidth: next })
  persist({ siderWidth: next })
}

export const setOutlineEnabled = (outlineEnabled: boolean) => {
  useSettings.setState({ outlineEnabled })
  persist({ outlineEnabled })
}

export const setOutlineDefaultCollapsed = (outlineDefaultCollapsed: boolean) => {
  useSettings.setState({ outlineDefaultCollapsed })
  persist({ outlineDefaultCollapsed })
}

export const setSessionInfoVisible = (sessionInfoVisible: boolean) => {
  useSettings.setState({ sessionInfoVisible })
  persist({ sessionInfoVisible })
}

export const setGroupCollapseMode = (groupCollapseMode: GroupCollapseMode) => {
  if (!GROUP_COLLAPSE_MODES.includes(groupCollapseMode)) {
    return
  }
  useSettings.setState({ groupCollapseMode })
  persist({ groupCollapseMode })
}

/** 仅“记住最后状态”模式会调用，记录单个分组最后一次是收起还是展开。 */
export const setGroupCollapsed = (groupId: string, collapsed: boolean) => {
  const current = useSettings.getState().collapsedGroupIds
  const next = collapsed
    ? Array.from(new Set([...current, groupId]))
    : current.filter((id) => id !== groupId)
  useSettings.setState({ collapsedGroupIds: next })
  persist({ collapsedGroupIds: next })
}

export const setBrandIcon = (brandIcon: BrandIcon) => {
  if (!BRAND_ICONS.includes(brandIcon)) {
    return
  }
  useSettings.setState({ brandIcon })
  persist({ brandIcon })
}

/** 允许暂时留空；侧边栏和标签页会回退到 appName。 */
export const setBrandText = (brandText: string) => {
  const next = brandText.slice(0, BRAND_TEXT_LIMIT)
  useSettings.setState({ brandText: next })
  persist({ brandText: next })
}

export const setFontFamily = (fontFamily: FontFamilyPreference) => {
  if (!FONT_FAMILIES.includes(fontFamily)) {
    return
  }
  useSettings.setState({ fontFamily })
  persist({ fontFamily })
}
