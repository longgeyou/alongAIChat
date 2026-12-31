/** 与本地 FastAPI 后端通信的薄封装：所有持久化数据都经由这些请求读写数据库。 */

export class BackendError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'BackendError'
    this.status = status
  }
}

/** 生产环境由后端同源托管；开发时（rspack serve）指向 127.0.0.1:8000，由后端允许本地 CORS。 */
export const BACKEND_ORIGIN: string =
  typeof __BACKEND_ORIGIN__ === 'string' ? __BACKEND_ORIGIN__ : ''

export const apiUrl = (path: string) => `${BACKEND_ORIGIN}${path}`

const errorMessage = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  if (!text) {
    return response.statusText || `请求失败（${response.status}）`
  }
  try {
    const body: unknown = JSON.parse(text)
    if (typeof body === 'object' && body !== null) {
      const record = body as {
        error?: { message?: unknown } | string
        detail?: unknown
      }
      if (typeof record.error === 'string') {
        return record.error
      }
      if (record.error && typeof record.error === 'object' && typeof record.error.message === 'string') {
        return record.error.message
      }
      if (typeof record.detail === 'string') {
        return record.detail
      }
    }
  } catch {
    // 非 JSON 响应直接展示原文
  }
  return text
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(apiUrl(path), init)
  } catch (error) {
    throw new BackendError(`无法连接本地服务：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    throw new BackendError(await errorMessage(response), response.status)
  }
  if (response.status === 204) {
    return undefined as T
  }
  const text = await response.text()
  if (!text) {
    return undefined as T
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new BackendError('本地服务返回了无法解析的内容', response.status)
  }
}

export const apiJson = <T>(method: string, path: string, body?: unknown): Promise<T> =>
  apiFetch<T>(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

/** 只在后端不可用时展示的错误信息 */
export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
