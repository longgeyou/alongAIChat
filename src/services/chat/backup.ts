import { formatDate } from '../../utils/format.js'
import * as db from './db.js'
import type { ImportProgressCallback } from './history/importArchive.js'
import { useSessionGroups } from './sessionGroupStore.js'
import { useSidebarLayout } from './sidebarLayout.js'
import { replaceHistory, useChatStore } from './store.js'
import type { Session } from './types.js'

export { BackupError } from './history/errors.js'

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const enqueueBackup = <T>(run: () => Promise<T>): Promise<T> => {
  const task = backupQueue.then(run)
  backupQueue = task.catch(() => {})
  return task
}

const backupFileName = (date: Date) => `deepseek_data-${formatDate(date)}.zip`
const textFileName = (date: Date) => `bosimaoyou_chats-${formatDate(date)}.zip`

// 列表和已加载内容保留导出开始时的快照；未打开的会话逐条读取，不填满详情缓存。
// 传入 ids 时只读取选中的会话，用于多选导出。
async function* readSessions(ids?: Set<string>): AsyncGenerator<Session> {
  const { sessions, sessionCache } = useChatStore.getState()
  for (const summary of sessions) {
    if (ids && !ids.has(summary.id)) {
      continue
    }
    const session = Object.hasOwn(sessionCache, summary.id)
      ? sessionCache[summary.id]
      : await db.loadSession(summary.id)
    if (!session) {
      throw new Error(`History session disappeared during export: ${summary.id}`)
    }
    // 详情读取期间可能重命名，归档标题与开始时的列表保持一致。
    yield { ...session, ...summary }
  }
}

/** 导出为历史会话导出格式的 ZIP，可再次导入。 */
export const exportHistory = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    const { exportArchive } = await import('./history/exportArchive.js')
    const now = new Date()
    const blob = await exportArchive(readSessions())
    return { name: backupFileName(now), blob }
  })

const buildTextArchive = async (sessions: AsyncIterable<Session>): Promise<Blob> => {
  const { exportTextArchive } = await import('./history/exportText.js')
  const { groups } = useSessionGroups.getState()
  const { order, sortMode } = useSidebarLayout.getState()
  return exportTextArchive(sessions, { groups, order, sortMode })
}

/** 导出为纯文本 ZIP：每个会话一个 TXT，只包含问题和回答正文。 */
export const exportHistoryText = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    const now = new Date()
    const blob = await buildTextArchive(readSessions())
    return { name: textFileName(now), blob }
  })

/** 多选导出：只导出选中的会话，仍按左侧栏分组目录结构放置（保留其所在分组路径）。 */
export const exportSelectedHistoryText = (ids: string[]): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    const now = new Date()
    const blob = await buildTextArchive(readSessions(new Set(ids)))
    return { name: textFileName(now), blob }
  })

/**
 * 确认覆盖后调用：先检查 ZIP 格式与版本，校验失败时保留正在生成的回答；
 * 通过后从 ZIP 流式写入暂存，成功才替换原有会话与图片原件。返回导入的会话数。
 */
export const importHistory = (file: File, onProgress?: ImportProgressCallback): Promise<number> =>
  enqueueBackup(async () => {
    const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
    await checkArchiveFormat(file)
    return replaceHistory(() => importArchive(file, onProgress))
  })

/** 确认删除后调用：以空历史原子替换全部本地会话与附件，保留 API Key 和其他设置。 */
export const clearHistory = (): Promise<void> =>
  enqueueBackup(async () => {
    await replaceHistory(async () => {})
  })
