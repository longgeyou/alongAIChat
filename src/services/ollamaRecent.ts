/** Ollama 模型使用记录与视图偏好（浏览器本地持久化）。 */

const RECENT_KEY = 'along:ollama-recent-models'
const VIEW_KEY = 'along:ollama-model-view'
const RECENT_LIMIT = 50

export type OllamaModelView = 'default' | 'recent'

export const readOllamaRecentModels = (): string[] => {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : []
  } catch {
    return []
  }
}

/** 记录模型最近被使用（用于「最近使用」视图排序），最新的排在最前。 */
export const recordOllamaModelUse = (name: string): void => {
  const value = name.trim()
  if (!value) {
    return
  }
  try {
    const current = readOllamaRecentModels()
    const next = [value, ...current.filter((item) => item !== value)].slice(0, RECENT_LIMIT)
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // 本地存储不可用时忽略
  }
}

export const readOllamaModelView = (): OllamaModelView => {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'recent' ? 'recent' : 'default'
  } catch {
    return 'default'
  }
}

export const saveOllamaModelView = (view: OllamaModelView): void => {
  try {
    window.localStorage.setItem(VIEW_KEY, view)
  } catch {
    // 本地存储不可用时忽略
  }
}
