import { BackendError, apiJson, apiUrl } from './backend.js'

export type BackupItem = { name: string; size: number; createdAt: number }

export type AttachmentFile = {
  id: string
  name: string
  mimeType: string
  size: number
  isImage: boolean
  createdAt: number
  refCount: number
  sessionTitles: string[]
  missing: boolean
}

export type AttachmentUser = {
  userId: string
  userName: string
  count: number
  totalSize: number
  files: AttachmentFile[]
}

export const fetchAttachments = () => apiJson<{ users: AttachmentUser[] }>('GET', '/api/admin/attachments')

export const deleteAttachments = (body: { ids?: string[]; userId?: string; all?: boolean }) =>
  apiJson<{ ok: boolean; removed: number; freedBytes: number }>('POST', '/api/admin/attachments/delete', body)

export const cleanupAttachments = () =>
  apiJson<{ ok: boolean; removed: number; freedBytes: number }>('POST', '/api/admin/attachments/cleanup', {})

export const fetchBackups = () => apiJson<{ backups: BackupItem[] }>('GET', '/api/data/backups')

export const createDataBackup = () => apiJson<BackupItem>('POST', '/api/data/backups', {})

export const deleteBackup = (name: string) =>
  apiJson<{ ok: boolean }>('DELETE', `/api/data/backups/${encodeURIComponent(name)}`)

export const restoreBackup = (name: string) =>
  apiJson<{ ok: boolean; backup?: string; reload?: boolean }>(
    'POST',
    `/api/data/backups/${encodeURIComponent(name)}/restore`,
    {}
  )

export const backupDownloadHref = (name: string) =>
  apiUrl(`/api/data/backups/${encodeURIComponent(name)}/download`)

export type ExportScope = 'all' | 'user' | 'sessions'
export type ExportFormat = 'zip' | 'db'

const readErrorText = async (response: Response): Promise<string> => {
  const fallback = response.statusText || `请求失败（${response.status}）`
  try {
    const text = await response.text()
    if (!text) {
      return fallback
    }
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; detail?: string }
    if (typeof parsed === 'object' && parsed !== null) {
      if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
        return parsed.error.message
      }
      if (typeof parsed.error === 'string') {
        return parsed.error
      }
      if (typeof parsed.detail === 'string') {
        return parsed.detail
      }
    }
    return text
  } catch {
    return fallback
  }
}

export const exportData = async (input: {
  scope: ExportScope
  format: ExportFormat
  userId?: string
  sessionIds?: string[]
}): Promise<Blob> => {
  let response: Response
  try {
    response = await fetch(apiUrl('/api/data/export'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  } catch (error) {
    throw new BackendError(
      `无法连接本地服务：${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    throw new BackendError(await readErrorText(response), response.status)
  }
  return response.blob()
}

export type ImportMode = 'overwrite' | 'merge'

export type ImportResult = {
  ok: boolean
  kind: 'full' | 'user' | 'sessions'
  mode?: ImportMode
  merged?: boolean
  usersAdded?: number
  usersMerged?: number
  backup?: string
  name?: string
  imported?: number
  sessions?: number
  sessionIds?: string[]
  reload?: boolean
}

export const importData = async (file: File, mode: ImportMode = 'overwrite'): Promise<ImportResult> => {
  const form = new FormData()
  form.append('file', file)
  form.append('mode', mode)
  let response: Response
  try {
    response = await fetch(apiUrl('/api/data/import'), { method: 'POST', body: form })
  } catch (error) {
    throw new BackendError(
      `无法连接本地服务：${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    throw new BackendError(await readErrorText(response), response.status)
  }
  return (await response.json()) as ImportResult
}
