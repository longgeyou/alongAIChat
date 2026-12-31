import { apiFetch, apiJson } from './backend.js'

export type OllamaModelDetails = {
  family: string
  parameterSize: string
  quantizationLevel: string
  format: string
}

export type OllamaModel = {
  name: string
  model: string
  size: number
  modifiedAt: string | null
  running: boolean
  details: OllamaModelDetails
}

export type OllamaRunningModel = {
  name: string
  model: string
  size: number
  sizeVram: number
  expiresAt: string | null
}

export type OllamaOverview = {
  online: boolean
  baseUrl: string
  version: string | null
  models: OllamaModel[]
  running: OllamaRunningModel[]
  keepAlive: string
  totalSize?: number
  error: string | null
}

export type OllamaConfig = {
  baseUrl: string
  keepAlive: string
}

export type OllamaKeepAlive = '5m' | '30m' | '1h' | '-1'

export const fetchOllamaOverview = () => apiFetch<OllamaOverview>('/api/ollama/overview')

export const saveOllamaConfig = (partial: Partial<OllamaConfig>) =>
  apiJson<OllamaConfig>('PUT', '/api/ollama/config', partial)

export const unloadOllamaModel = (model: string) =>
  apiJson<{ ok: boolean }>('POST', '/api/ollama/unload', { model })
