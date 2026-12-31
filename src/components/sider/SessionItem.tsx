import clsx from 'clsx'
import { useState, type DragEvent } from 'react'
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
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import { showChat } from '../../app/viewState.js'
import { SidebarCheckbox } from './SidebarCheckbox.js'
import styles from './SessionItem.module.css'

export const SessionItem = ({
  session,
  active,
  depth,
  showTime,
  timeLabel,
  selectable,
  selected,
  onToggleSelect,
  dragging,
  dropPosition,
  draggable,
  onDelete,
  onMove,
  onSelect,
  actions = true,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  session: SessionSummary
  active: boolean
  depth: number
  showTime: boolean
  timeLabel: string
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  dragging?: boolean
  dropPosition?: 'before' | 'after' | null
  draggable?: boolean
  onDelete: () => void
  onMove: () => void
  onSelect?: () => void
  actions?: boolean
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void
  onDrop?: (event: DragEvent<HTMLDivElement>) => void
  onDragEnd?: () => void
}) => {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const displayTitle = session.title || t('untitledChat')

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
        style={{ marginLeft: `${depth * 14}px` }}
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
      className={clsx(
        styles.item,
        active && styles.active,
        session.archived && styles.archived,
        selectable && styles.selectable,
        selected && styles.selected,
        dragging && styles.dragging,
        dropPosition === 'before' && styles.dropBefore,
        dropPosition === 'after' && styles.dropAfter
      )}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      data-session-id={session.id}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onClick={() => {
        if (selectable) {
          onToggleSelect?.()
          return
        }
        showChat()
        if (onSelect) {
          onSelect()
        } else {
          selectSession(session.id)
        }
        closeMobileSider()
      }}
    >
      {selectable ? (
        <SidebarCheckbox
          checked={Boolean(selected)}
          label={displayTitle}
          onChange={() => onToggleSelect?.()}
        />
      ) : null}
      <div className={styles.title}>{displayTitle}</div>
      {showTime ? <span className={styles.time}>{timeLabel}</span> : null}
      {actions ? (
        <div
          className={styles.action}
          onClick={(event) => event.stopPropagation()}
          onDragStart={(event) => event.preventDefault()}
        >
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
      ) : null}
    </div>
  )
}
