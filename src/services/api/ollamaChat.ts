import { BACKEND_ORIGIN } from '../backend.js'
import { ApiError } from './client.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type { MessageStreamEvent } from './types.js'

export type OllamaChatFileRef = {
  id: string
  name: string
  isImage?: boolean
  mimeType?: string
}

export type OllamaChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
  /** 本地附件引用：后端据此解析本机存储的文件（用于文件读取工具 / 视觉输入） */
  files?: OllamaChatFileRef[]
}

export type OllamaChatRequest = {
  model: string
  messages: OllamaChatMessage[]
  think?: boolean
  /** 本轮是否启用联网搜索工具（需在 Ollama 本地页面已开启联网搜索） */
  webSearch?: boolean
  options?: Record<string, number>
}

/**
 * POST /api/ollama/chat：后端把 Ollama 的 NDJSON 流翻译成与前面相同的消息事件格式，
 * 供现有的回复归并逻辑消费；模型、参数和连接由 Ollama 自己管理。
 */
export async function* streamOllamaChat(
  request: OllamaChatRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  let response: Response
  try {
    response = await fetch(`${BACKEND_ORIGIN}/api/ollama/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(request),
      signal,
    })
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let message = text || response.statusText
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed === 'object' && parsed !== null) {
        const body = parsed as { error?: { message?: string } | string }
        if (typeof body.error === 'string') {
          message = body.error
        } else if (body.error && typeof body.error.message === 'string') {
          message = body.error.message
        }
      }
    } catch {
      // 直接展示原文
    }
    throw new ApiError('http', message, response.status)
  }
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw new ApiError('protocol', '本地模型返回了无法识别的响应')
  }
  for await (const { data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      continue
    }
    if (typeof payload === 'object' && payload !== null && 'error' in payload) {
      const errorBody = payload as { error?: { message?: string } | string }
      const message =
        typeof errorBody.error === 'string' ? errorBody.error : errorBody.error?.message ?? '本地模型请求失败'
      throw new ApiError('stream', message)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  throw new ApiError('interrupted', '')
}
