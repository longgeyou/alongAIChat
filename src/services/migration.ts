import { openDB } from 'idb'
import { BACKEND_ORIGIN, apiJson } from './backend.js'

const LEGACY_PREFIX = 'chat-demo:'
const LEGACY_DB = 'chat-demo'

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(`${LEGACY_PREFIX}${key}`)
  } catch {
    return null
  }
}

const parseJson = (key: string): unknown => {
  const raw = read(key)
  if (!raw) {
    return null
  }
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

const parseNumber = (key: string, min: number, max: number, integer = false): number | null => {
  const raw = read(key)
  if (raw === null || raw.trim() === '') {
    return null
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) {
    return null
  }
  return integer && !Number.isInteger(value) ? null : value
}

const BRAND_ICON_IDS = [
  'cat',
  'apple',
  'orange',
  'banana',
  'avocado',
  'blueberry',
  'grape',
  'peach',
] as const

const THEMES = ['pixel', 'cyber', 'light', 'dark', 'system'] as const
const EFFORTS = ['none', 'low', 'high', 'max'] as const
const FONTS = ['default', 'lxgw', 'stkaiti', 'yahei'] as const
const COLLAPSE_MODES = ['expanded', 'collapsed', 'remember'] as const

/** 读取旧版保存在 localStorage 中的设置，并转换为后端 settings 字段。 */
const readLegacySettings = (): Record<string, unknown> => {
  const result: Record<string, unknown> = {}
  const push = (key: string, value: unknown) => {
    if (value !== undefined && value !== null) {
      result[key] = value
    }
  }
  const locale = read('locale')
  if (locale === 'zh-CN' || locale === 'en-US') {
    push('locale', locale)
  }
  const theme = read('theme-preference')
  if (THEMES.includes(theme as (typeof THEMES)[number])) {
    push('themePreference', theme)
  }
  const location = parseJson('location')
  if (location) {
    push('location', location)
  }
  const voice = read('tts-voice')
  if (voice === 'stella' || voice === 'tide') {
    push('ttsVoice', voice)
  }
  const model = read('model')
  if (model === 'deepseek-flash' || model === 'deepseek-v4-pro') {
    push('model', model)
  }
  const effort = read('reasoning-effort')
  if (EFFORTS.includes(effort as (typeof EFFORTS)[number])) {
    push('reasoningEffort', effort)
  } else if (read('thinking') === 'true') {
    push('reasoningEffort', 'high')
  }
  const maxTokens = parseNumber('max-tokens', 1, 393216, true)
  if (read('max-tokens') !== null) {
    push('maxTokens', maxTokens)
  }
  const temperature = parseNumber('temperature', 0, 2)
  if (read('temperature') !== null) {
    push('temperature', temperature)
  }
  if (read('search') !== null) {
    push('search', read('search') === 'true')
  }
  if (read('sider-collapsed') !== null) {
    push('siderCollapsed', read('sider-collapsed') === 'true')
  }
  const siderWidth = parseNumber('sider-width', 220, 480, true)
  if (siderWidth !== null) {
    push('siderWidth', siderWidth)
  }
  if (read('outline-enabled') !== null) {
    push('outlineEnabled', read('outline-enabled') !== 'false')
  }
  if (read('outline-default-collapsed') !== null) {
    push('outlineDefaultCollapsed', read('outline-default-collapsed') === 'true')
  }
  const outlineWidth = parseNumber('outline-width', 180, 480, true)
  if (outlineWidth !== null) {
    push('outlineWidth', outlineWidth)
  }
  if (read('session-info-visible') !== null) {
    push('sessionInfoVisible', read('session-info-visible') !== 'false')
  }
  const collapseMode = read('group-collapse-mode')
  if (COLLAPSE_MODES.includes(collapseMode as (typeof COLLAPSE_MODES)[number])) {
    push('groupCollapseMode', collapseMode)
  }
  const collapsed = parseJson('collapsed-group-ids')
  if (Array.isArray(collapsed)) {
    push('collapsedGroupIds', collapsed)
  }
  const brandIcon = read('brand-icon')
  if (BRAND_ICON_IDS.includes(brandIcon as (typeof BRAND_ICON_IDS)[number])) {
    push('brandIcon', brandIcon)
  }
  const brandText = read('brand-text')
  if (brandText !== null) {
    push('brandText', brandText)
  }
  const font = read('font-family')
  if (FONTS.includes(font as (typeof FONTS)[number])) {
    push('fontFamily', font)
  }
  return result
}

type LegacyFile = { id: string; blob: Blob }

const readLegacyIndexedDb = async (): Promise<{ sessions: unknown[]; files: LegacyFile[] }> => {
  if (typeof indexedDB === 'undefined') {
    return { sessions: [], files: [] }
  }
  let exists = true
  try {
    if (typeof indexedDB.databases === 'function') {
      const databases = await indexedDB.databases()
      exists = databases.some((item) => item.name === LEGACY_DB)
    }
  } catch {
    exists = true
  }
  if (!exists) {
    return { sessions: [], files: [] }
  }
  let db
  try {
    db = await openDB(LEGACY_DB)
    const stores = db.objectStoreNames
    const sessions = stores.contains('sessions') ? await db.getAll('sessions') : []
    const files = stores.contains('files') ? await db.getAll('files') : []
    return {
      sessions,
      files: files
        .filter(
          (item): item is { id: string; blob: Blob } =>
            typeof item === 'object' && item !== null && typeof (item as LegacyFile).id === 'string' && (item as LegacyFile).blob instanceof Blob
        )
        .map((item) => ({ id: item.id, blob: item.blob })),
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[migration] read IndexedDB failed', error)
    return { sessions: [], files: [] }
  } finally {
    db?.close()
  }
}

const uploadLegacyFile = async (file: LegacyFile): Promise<void> => {
  const form = new FormData()
  form.append('file', file.blob, file.id)
  const response = await fetch(`${BACKEND_ORIGIN}/api/files/${encodeURIComponent(file.id)}`, {
    method: 'POST',
    body: form,
  })
  if (!response.ok) {
    throw new Error(`upload legacy file failed (${response.status})`)
  }
}

const clearLegacyLocalStorage = () => {
  try {
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && key.startsWith(LEGACY_PREFIX)) {
        keys.push(key)
      }
    }
    keys.forEach((key) => localStorage.removeItem(key))
  } catch {
    // 忽略清理失败
  }
}

const deleteLegacyDb = () =>
  new Promise<void>((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(LEGACY_DB)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })

/**
 * 首次启动时把旧版浏览器数据（localStorage 设置 + IndexedDB 会话与附件）迁移到数据库的默认用户空间。
 * 迁移成功后清理旧数据；失败时保留旧数据，下次启动可重试。
 */
export const migrateLegacyData = async (): Promise<void> => {
  const settings = readLegacySettings()
  const apiKey = read('api-key')
  const billing = parseJson('billing')
  const groupsRaw = parseJson('session-groups')
  const groups = Array.isArray(groupsRaw) ? groupsRaw : []
  const sidebar = parseJson('sidebar-layout')
  const indexed = await readLegacyIndexedDb()

  const hasSettings = Object.keys(settings).length > 0
  const hasAnything =
    hasSettings ||
    Boolean(apiKey) ||
    Boolean(billing) ||
    groups.length > 0 ||
    Boolean(sidebar) ||
    indexed.sessions.length > 0 ||
    indexed.files.length > 0

  if (!hasAnything) {
    clearLegacyLocalStorage()
    await deleteLegacyDb()
    return
  }

  for (const file of indexed.files) {
    try {
      await uploadLegacyFile(file)
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('[migration] skipped legacy file', file.id, error)
    }
  }

  await apiJson('POST', '/api/migrate/local', {
    settings: hasSettings ? settings : undefined,
    apiKey: apiKey || undefined,
    billing: billing || undefined,
    groups: groups.length > 0 ? groups : undefined,
    sidebar: sidebar || undefined,
    sessions: indexed.sessions.length > 0 ? indexed.sessions : undefined,
  })

  clearLegacyLocalStorage()
  await deleteLegacyDb()
}
