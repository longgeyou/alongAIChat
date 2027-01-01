import { apiJson } from './backend.js'

export type DeepseekConfig = {
  configured: boolean
  keyMasked: string
  baseUrl: string
  disabled: boolean
}

export const fetchDeepseekConfig = () => apiJson<DeepseekConfig>('GET', '/api/deepseek/config')

export const saveDeepseekConfig = (input: {
  apiKey?: string
  baseUrl?: string
  disabled?: boolean
}) => apiJson<DeepseekConfig>('PUT', '/api/deepseek/config', input)

/** 用候选 Key（留空则用已保存的 Key）测试 DeepSeek 接口是否可用。 */
export const verifyDeepseekKey = (apiKey?: string) =>
  apiJson<{ ok: boolean }>('POST', '/api/deepseek/verify', apiKey ? { apiKey } : {})
