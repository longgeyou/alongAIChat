import { translate } from '../../../i18n/index.js'
import { getVisibleMessages } from '../branches.js'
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

const divider = '='.repeat(72)

/** 一条回答只导出正文块，思考过程和服务端模板提示不写入文本。 */
const assistantText = (message: Extract<Session['messages'][number], { role: 'assistant' }>) =>
  message.blocks
    .flatMap((block) =>
      block.type === 'text' && !block.isTemplate && block.text.trim() ? [block.text.trim()] : []
    )
    .join('\n\n')

const turnDivider = (round: number): string =>
  `-------------------- ${translate('exportTextRound', { round: String(round) })} --------------------`

/** 一个会话一份文本；每轮问答用固定分隔线隔开，方便快速定位。 */
export const sessionText = (session: Session): string => {
  const lines: string[] = [
    divider,
    `${translate('exportTextSession')}: ${session.title || translate('exportTextUntitled')}`,
    `${translate('exportTextCreatedAt')}: ${formatTimestamp(session.createdAt)}`,
    divider,
    '',
  ]
  let round = 0
  for (const message of getVisibleMessages(session)) {
    if (message.role === 'user') {
      round += 1
      lines.push(
        turnDivider(round),
        `【${translate('exportTextUser')}】 ${formatTimestamp(message.createdAt)}`,
        message.content.trim()
      )
      if (message.files.length > 0) {
        lines.push(
          `${translate('exportTextAttachments')}: ${message.files.map((file) => file.name).join(', ')}`
        )
      }
      lines.push('')
      continue
    }
    const text = assistantText(message)
    if (!text) {
      continue
    }
    const model = message.responseModel ?? message.model
    lines.push(
      `【${translate('exportTextAssistant')}】 ${formatTimestamp(message.createdAt)}${
        model ? ` · ${model}` : ''
      }`,
      text,
      ''
    )
  }
  return lines.join('\n')
}

/** 文件名只保留常见可见字符，并加序号避免同名或清洗后重名。 */
export const sessionFileName = (session: Session, index: number): string => {
  const title = (session.title || translate('exportTextUntitled'))
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  const stem = (title || translate('exportTextUntitled')).slice(0, 80)
  return `${String(index + 1).padStart(2, '0')}-${stem}.txt`
}

/** 每个会话一个 TXT，再打包成一个 ZIP；只导出当前选中的分支。 */
export const exportTextArchive = async (
  sessions: Iterable<Session> | AsyncIterable<Session>
): Promise<Blob> => {
  const entries: { name: string; blob: Blob }[] = []
  let index = 0
  for await (const session of sessions) {
    const text = sessionText(session)
    // UTF-8 BOM 让 Windows 记事本等旧版编辑器正确识别中文。
    entries.push({
      name: sessionFileName(session, index),
      blob: new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }),
    })
    index += 1
  }
  return writeArchive(entries)
}
