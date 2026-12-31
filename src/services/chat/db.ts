import { apiFetch, apiJson, BACKEND_ORIGIN, BackendError } from '../backend.js'
import { getVisibleMessages } from './branches.js'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'

/** 文件原件按附件的本地 id 存放在后端 data/files/，这里只缓存页面内读取到的 Blob。 */
export type StoredFile = {
  id: string
  blob: Blob
}

const json = (method: string, path: string, body?: unknown) => apiJson<unknown>(method, path, body)

const uploadedFileIds = new Set<string>()
const fileCache = new Map<string, Blob>()
const FILE_CACHE_LIMIT = 40

const uploadBlob = async (file: StoredFile): Promise<void> => {
  if (uploadedFileIds.has(file.id)) {
    return
  }
  const form = new FormData()
  form.append('file', file.blob, file.id)
  const filename = (file.blob as File).name
  if (filename) {
    form.append('name', filename)
  }
  if (file.blob.type) {
    form.append('mime_type', file.blob.type)
  }
  await apiFetch(`/api/files/${encodeURIComponent(file.id)}`, { method: 'POST', body: form })
  uploadedFileIds.add(file.id)
}

export const loadSessionSummaries = async (): Promise<SessionSummary[]> => {
  const data = await apiFetch<{ sessions: SessionSummary[] }>('/api/sessions')
  return data.sessions.map((session) => ({
    ...session,
    groupId: session.groupId ?? null,
    archived: session.archived === true,
  }))
}

export const loadSession = async (id: string): Promise<Session | undefined> => {
  try {
    return await apiFetch<Session>(`/api/sessions/${encodeURIComponent(id)}`)
  } catch (error) {
    if (error instanceof BackendError && error.status === 404) {
      return undefined
    }
    throw error
  }
}

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  for (const file of files) {
    await uploadBlob(file)
  }
  await json('PUT', `/api/sessions/${encodeURIComponent(session.id)}`, session)
}

/** 未打开的会话也可重命名，只发送需要更新的字段。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  await json('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { title })
}

export const saveSessionSummary = async (summary: SessionSummary): Promise<void> => {
  await json('PATCH', `/api/sessions/${encodeURIComponent(summary.id)}`, {
    title: summary.title,
    groupId: summary.groupId ?? null,
    archived: summary.archived === true,
  })
}

export const updateSessionGroup = async (id: string, groupId: string | null): Promise<void> => {
  await json('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { groupId })
}

export const updateSessionArchived = async (id: string, archived: boolean): Promise<void> => {
  await json('PATCH', `/api/sessions/${encodeURIComponent(id)}`, { archived })
}

/** 删除会话，后端会一并清理不再被任何消息引用的附件原件。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  await json('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}`)
}

export const saveFiles = async (files: StoredFile[]): Promise<void> => {
  for (const file of files) {
    await uploadBlob(file)
  }
}

export const loadFile = async (id: string): Promise<Blob | undefined> => {
  const cached = fileCache.get(id)
  if (cached) {
    return cached
  }
  try {
    const response = await fetch(`${BACKEND_ORIGIN}/api/files/${encodeURIComponent(id)}`)
    if (!response.ok) {
      return undefined
    }
    const blob = await response.blob()
    if (fileCache.size >= FILE_CACHE_LIMIT) {
      const first = fileCache.keys().next().value
      if (first !== undefined) {
        fileCache.delete(first)
      }
    }
    fileCache.set(id, blob)
    return blob
  } catch {
    return undefined
  }
}

// ---------- 历史导入暂存（仅保存在当前页面内存） ----------

const stagingSessions = new Map<string, Session>()
const stagingFiles = new Map<string, StoredFile>()

export const clearStaging = async (): Promise<void> => {
  stagingSessions.clear()
  stagingFiles.clear()
}

export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  for (const session of sessions) {
    stagingSessions.set(session.id, session)
  }
}

export const saveStagingFiles = async (files: StoredFile[]): Promise<void> => {
  for (const file of files) {
    stagingFiles.set(file.id, file)
  }
}

/** 回填 MIME，保留归档中的 isImage 标识。 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  for (const id of sessionIds) {
    const session = stagingSessions.get(id)
    if (!session) {
      continue
    }
    for (const message of session.messages) {
      if (message.role !== 'user') {
        continue
      }
      for (const file of message.files) {
        const type = types.get(file.id) ?? ''
        if (file.mimeType !== type) {
          file.mimeType = type
        }
      }
    }
  }
}

/** 导入完成：上传图片原件，再用一次请求原子替换当前用户的全部会话。 */
export const commitStaging = async (): Promise<SessionSummary[]> => {
  for (const file of stagingFiles.values()) {
    await uploadBlob(file)
  }
  const sessions = [...stagingSessions.values()]
  await apiJson('POST', '/api/sessions/replace', { sessions })
  const summaries = sessions.map((session) => toSessionSummary(session, getVisibleMessages(session)))
  stagingSessions.clear()
  stagingFiles.clear()
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
