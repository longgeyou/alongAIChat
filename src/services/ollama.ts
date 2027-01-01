import { apiFetch, apiJson } from './backend.js'

export type OllamaModelDetails = {
  family: string
  parameterSize: string
  quantizationLevel: string
  format: string
}

/** 单个模型的上下文与保持时间设定（keepAlive 为秒数，-1 表示永久） */
export type OllamaModelSettings = {
  numCtx: number
  keepAlive: number
}

export type OllamaModel = {
  name: string
  model: string
  size: number
  modifiedAt: string | null
  running: boolean
  settings: OllamaModelSettings
  details: OllamaModelDetails
}

export type OllamaRunningModel = {
  name: string
  model: string
  size: number
  sizeVram: number
  expiresAt: string | null
  processor: string
  settings: OllamaModelSettings
}

export type OllamaOverview = {
  online: boolean
  disabled: boolean
  fileToolEnabled: boolean
  webSearchEnabled: boolean
  webSearchLimit: number
  baseUrl: string
  version: string | null
  models: OllamaModel[]
  running: OllamaRunningModel[]
  keepAlive: string
  defaults: OllamaModelSettings
  totalSize?: number
  error: string | null
}

export type OllamaConfig = {
  baseUrl: string
  keepAlive: string
  disabled?: boolean
  fileToolEnabled?: boolean
  webSearchEnabled?: boolean
  /** 联网搜索次数上限：0 表示不限制 */
  webSearchLimit?: number
}

export const fetchOllamaOverview = () => apiFetch<OllamaOverview>('/api/ollama/overview')

export const saveOllamaConfig = (partial: Partial<OllamaConfig>) =>
  apiJson<OllamaConfig>('PUT', '/api/ollama/config', partial)

export const unloadOllamaModel = (model: string) =>
  apiJson<{ ok: boolean }>('POST', '/api/ollama/unload', { model })

export const launchOllamaService = () =>
  apiJson<{ ok: boolean; alreadyRunning?: boolean; started?: boolean; baseUrl: string }>(
    'POST',
    '/api/ollama/launch',
    {},
  )

export const shutdownOllamaService = () =>
  apiJson<{ ok: boolean; alreadyStopped?: boolean; stopped?: boolean; baseUrl: string }>(
    'POST',
    '/api/ollama/shutdown',
    {},
  )

export const startOllamaModel = (model: string) =>
  apiJson<{ ok: boolean; model: string; settings: OllamaModelSettings }>('POST', '/api/ollama/start', {
    model,
  })

export const saveOllamaModelSettings = (
  model: string,
  context: string,
  keepAlive: string,
  apply = true,
) =>
  apiJson<{ ok: boolean; model: string; applied: boolean; settings: OllamaModelSettings }>(
    'PUT',
    '/api/ollama/models/settings',
    { model, context, keepAlive, apply },
  )
