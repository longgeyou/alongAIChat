import clsx from 'clsx'
import { memo, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconArchiveOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconFolderOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import {
  renameSession,
  selectSession,
  setSessionArchived,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { summarizeUsageEntries, formatCost, formatTokens, useBilling } from '../../services/billing.js'
import { useSettings } from '../../services/settings.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

const formatCreatedAt = (value: number, locale: string): string => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    return ''
  }
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export const SessionItem = memo(function SessionItem({
  session,
  active,
  onDelete,
  onMove,
}: {
  session: SessionSummary
  active: boolean
  onDelete: () => void
  onMove: () => void
}) {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const showInfo = useSettings((state) => state.sessionInfoVisible)
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)
  const [editing, setEditing] = useState(false)
  const displayTitle = session.title || t('untitledChat')
  const usage = useMemo(
    () =>
      summarizeUsageEntries(session.usageEntries ?? [], {
        periodMode,
        prices,
        schedule,
      }),
    [periodMode, prices, schedule, session.usageEntries]
  )

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(styles.item, active && styles.active, showInfo && styles.withInfo)}
      data-session-id={session.id}
      onClick={() => {
        selectSession(session.id)
        closeMobileSider()
      }}
    >
      <div className={styles.titleRow}>
        <div className={styles.title}>{displayTitle}</div>
        <div className={styles.action} onClick={(event) => event.stopPropagation()}>
          <IconButton
            icon={<IconArchiveOutline16 />}
            tooltip={session.archived ? t('sessionItemMenuUnarchiveOption') : t('archive')}
            onClick={() => setSessionArchived(session.id, !session.archived)}
          />
          <Menu
            options={[
              {
                key: 'rename',
                label: t('sessionItemMenuRenameOption'),
                icon: <IconEditOutline16 />,
                onSelect: () => setEditing(true),
              },
              {
                key: 'move',
                label: t('sessionItemMenuMoveOption'),
                icon: <IconFolderOutline16 />,
                onSelect: onMove,
              },
              {
                key: 'delete',
                label: t('delete'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: onDelete,
              },
            ]}
          >
            {({ toggle }) => (
              <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
            )}
          </Menu>
        </div>
      </div>
      {showInfo ? (
        <div className={styles.info}>
          <time dateTime={new Date(session.createdAt).toISOString()}>
            {formatCreatedAt(session.createdAt, locale)}
          </time>
          <span>{formatTokens(usage.tokens, locale)} Token</span>
          <span>{formatCost(usage.cost, locale)}</span>
        </div>
      ) : null}
    </div>
  )
})
