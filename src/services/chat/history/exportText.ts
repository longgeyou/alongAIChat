import { translate } from '../../../i18n/index.js'
import { getVisibleMessages } from '../branches.js'
import { containerKey, groupItemKey, sessionItemKey, type SidebarSortMode } from '../sidebarLayout.js'
import type { ChatGroup } from '../sessionGroupStore.js'
import type { Session } from '../types.js'
import { writeArchive } from './zipWriter.js'

const pad = (value: number) => String(value).padStart(2, '0')

/** 使用浏览器本地时间，导出的文本不依赖界面语言。 */
const formatTimestamp = (timestamp: number): string => {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) {
    return ''
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 一条回答只导出正文块，思考过程和服务端模板提示不写入文本。 */
const assistantText = (message: Extract<Session['messages'][number], { role: 'assistant' }>) =>
  message.blocks
    .flatMap((block) =>
      block.type === 'text' && !block.isTemplate && block.text.trim() ? [block.text.trim()] : []
    )
    .join('\n\n')

/**
 * 一个会话一份文本。
 * 开头是会话标题的一级标题与创建时间引用块；每轮以“# ==========第n轮”开头，
 * 依次输出该轮时间、“用户提问”、代码块包裹的提问正文，最后是回答正文。
 */
export const sessionText = (session: Session): string => {
  const title = session.title || translate('exportTextUntitled')
  const lines: string[] = [
    `# ${title}`,
    '',
    `> ${translate('exportTextCreatedAt')}: ${formatTimestamp(session.createdAt)}`,
    '',
  ]
  let round = 0
  let answerLines: string[] = []

  const flushAnswer = () => {
    if (answerLines.length === 0) {
      return
    }
    lines.push(answerLines.join('\n\n'), '')
    answerLines = []
  }

  for (const message of getVisibleMessages(session)) {
    if (message.role === 'user') {
      flushAnswer()
      round += 1
      const question = message.content.trim()
      lines.push(
        `# ==========第${round}轮`,
        formatTimestamp(message.createdAt),
        translate('exportTextUser'),
        '```',
        question,
        '```',
        ''
      )
      continue
    }
    const text = assistantText(message)
    if (text) {
      answerLines.push(text)
    }
  }
  flushAnswer()
  return lines.join('\n')
}

/** 文件名/目录名只保留常见可见字符，去掉路径分隔符、控制字符与末尾的点/空格。 */
const sanitizeSegment = (value: string, fallback: string): string => {
  const cleaned = value
    .normalize('NFC')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  return cleaned || fallback
}

/** 同一目录下避免重名（Windows 解压也不区分大小写）。 */
const allocateName = (raw: string, used: Set<string>, fallback: string): string => {
  const base = sanitizeSegment(raw, fallback).slice(0, 80)
  let candidate = base
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base} (${suffix})`
    suffix += 1
  }
  used.add(candidate.toLowerCase())
  return candidate
}

/** 同一目录下的会话文件名：编号 + 标题，重名时在扩展名前追加序号。 */
const allocateSessionFileName = (
  session: Session,
  index: number,
  used: Set<string>
): string => {
  const title = sanitizeSegment(
    session.title || translate('exportTextUntitled'),
    translate('exportTextUntitled')
  )
  const stem = `${String(index + 1).padStart(2, '0')}-${title}`.slice(0, 80)
  let suffix = 1
  let fileName = `${stem}.txt`
  while (used.has(fileName.toLowerCase())) {
    suffix += 1
    fileName = `${stem} (${suffix}).txt`
  }
  used.add(fileName.toLowerCase())
  return fileName
}

/** 会话文件名：目录内按侧边栏顺序编号，避免同名覆盖并保持顺序。 */
export const sessionFileName = (session: Session, index: number): string => {
  const title = sanitizeSegment(
    session.title || translate('exportTextUntitled'),
    translate('exportTextUntitled')
  )
  return `${String(index + 1).padStart(2, '0')}-${title}.txt`
}

const sessionFileBlob = (session: Session): Blob =>
  // UTF-8 BOM 让 Windows 记事本等旧版编辑器正确识别中文。
  new Blob(['\uFEFF', sessionText(session)], { type: 'text/plain;charset=utf-8' })

export type TextArchiveOptions = {
  groups: ChatGroup[]
  order: Record<string, string[]>
  sortMode: SidebarSortMode
}

/**
 * 每个会话一个 TXT，再按左侧栏会话区的分组目录结构打包成 ZIP：
 * 分组映射为文件夹（支持嵌套），顶部未分组会话放在 ZIP 根目录；
 * 同一目录内按侧边栏保存的排序（手动或最近更新）排列并编号。
 */
export const exportTextArchive = async (
  sessions: Iterable<Session> | AsyncIterable<Session>,
  options?: TextArchiveOptions
): Promise<Blob> => {
  const allSessions: Session[] = []
  for await (const session of sessions) {
    allSessions.push(session)
  }

  const groups = options?.groups ?? []
  const order = options?.order ?? {}
  const sortMode = options?.sortMode ?? 'manual'
  const groupMap = new Map(groups.map((group) => [group.id, group]))
  const sessionMap = new Map(allSessions.map((session) => [session.id, session]))
  const childGroups = new Map<string | null, ChatGroup[]>()
  for (const group of groups) {
    const parentId = group.parentId && groupMap.has(group.parentId) ? group.parentId : null
    const list = childGroups.get(parentId) ?? []
    list.push(group)
    childGroups.set(parentId, list)
  }
  const sessionsByGroup = new Map<string | null, Session[]>()
  for (const session of allSessions) {
    const groupId = session.groupId && groupMap.has(session.groupId) ? session.groupId : null
    const list = sessionsByGroup.get(groupId) ?? []
    list.push(session)
    sessionsByGroup.set(groupId, list)
  }

  const groupScore = (groupId: string, seen = new Set<string>()): number => {
    if (seen.has(groupId)) {
      return 0
    }
    seen.add(groupId)
    const group = groupMap.get(groupId)
    let score = group?.createdAt ?? 0
    for (const session of sessionsByGroup.get(groupId) ?? []) {
      score = Math.max(score, session.updatedAt)
    }
    for (const child of childGroups.get(groupId) ?? []) {
      score = Math.max(score, groupScore(child.id, seen))
    }
    return score
  }

  const orderKeys = (parentId: string | null): string[] => {
    const childGroupList = childGroups.get(parentId) ?? []
    const childSessionList = [...(sessionsByGroup.get(parentId) ?? [])].sort(
      (a, b) => b.updatedAt - a.updatedAt
    )
    const present = new Set<string>([
      ...childGroupList.map((group) => groupItemKey(group.id)),
      ...childSessionList.map((session) => sessionItemKey(session.id)),
    ])
    const saved = order[containerKey(parentId)] ?? []
    const keys = saved.filter((key) => present.has(key))
    const ordered = new Set(keys)
    for (const group of childGroupList) {
      const key = groupItemKey(group.id)
      if (!ordered.has(key)) {
        keys.push(key)
        ordered.add(key)
      }
    }
    for (const session of childSessionList) {
      const key = sessionItemKey(session.id)
      if (!ordered.has(key)) {
        keys.push(key)
        ordered.add(key)
      }
    }
    if (sortMode === 'recent') {
      keys.sort((a, b) => {
        const score = (key: string) =>
          key.startsWith('g:')
            ? groupScore(key.slice(2))
            : (sessionMap.get(key.slice(2))?.updatedAt ?? 0)
        return score(b) - score(a)
      })
    }
    return keys
  }

  const entries: { name: string; blob: Blob }[] = []
  const groupFallback = translate('exportTextGroupFallback')

  const walk = (parentId: string | null, folderPath: string) => {
    const used = new Set<string>()
    let fileIndex = 0
    for (const key of orderKeys(parentId)) {
      if (key.startsWith('g:')) {
        const group = groupMap.get(key.slice(2))
        if (!group) {
          continue
        }
        const folderName = allocateName(group.name, used, groupFallback)
        walk(group.id, folderPath ? `${folderPath}/${folderName}` : folderName)
        continue
      }
      const session = sessionMap.get(key.slice(2))
      if (!session) {
        continue
      }
      const fileName = allocateSessionFileName(session, fileIndex, used)
      entries.push({
        name: folderPath ? `${folderPath}/${fileName}` : fileName,
        blob: sessionFileBlob(session),
      })
      fileIndex += 1
    }
  }

  walk(null, '')
  return writeArchive(entries)
}
