import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconArchiveOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconFolderOutline16,
  IconPanelLeftOutline16,
  IconPlusOutline16,
  IconSettingsOutline16,
  IconTrashOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { BrandMark } from '../base/BrandMark.js'
import { brandColorValue } from '../../app/brand.js'
import { setGroupCollapsed, setSiderCollapsed, useSettings } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import {
  moveSessionToGroup,
  newChat,
  removeSession,
  useChatStore,
} from '../../services/chat/store.js'
import { useSessionGroups, type ChatGroup } from '../../services/chat/sessionGroupStore.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

type GroupEditor = {
  mode: 'create' | 'rename'
  groupId?: string
  value: string
}

/** 展开的侧边栏：名称与收起按钮、开启新对话、按分组/时间分组的会话列表、底部设置；移动端放在抽屉里，收起按钮关闭抽屉 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const chatGroups = useSessionGroups((state) => state.groups)
  const createGroup = useSessionGroups((state) => state.createGroup)
  const renameGroup = useSessionGroups((state) => state.renameGroup)
  const removeGroup = useSessionGroups((state) => state.removeGroup)
  const [now, setNow] = useState(Date.now)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<ChatGroup | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [moving, setMoving] = useState<SessionSummary | null>(null)
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const groupCollapseMode = useSettings((state) => state.groupCollapseMode)
  const rememberedCollapsed = useSettings((state) => state.collapsedGroupIds)
  const brandIcon = useSettings((state) => state.brandIcon)
  const brandText = useSettings((state) => state.brandText)
  const brandColor = useSettings((state) => state.brandColor)
  const brandTitle = brandText.trim() || t('appName')
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({})

  // 切换全局策略时丢弃本次会话里的临时展开/收起，立即按新策略显示。
  useEffect(() => {
    setCollapsedOverrides({})
  }, [groupCollapseMode])

  const isGroupCollapsed = (groupId: string): boolean => {
    const override = collapsedOverrides[groupId]
    if (override !== undefined) {
      return override
    }
    if (groupCollapseMode === 'collapsed') {
      return true
    }
    return groupCollapseMode === 'remember' && rememberedCollapsed.includes(groupId)
  }

  const toggleGroup = (groupId: string) => {
    const next = !isGroupCollapsed(groupId)
    setCollapsedOverrides((current) => ({ ...current, [groupId]: next }))
    if (groupCollapseMode === 'remember') {
      setGroupCollapsed(groupId, next)
    }
  }

  const sections = useMemo(() => {
    const knownGroups = new Set(chatGroups.map((group) => group.id))
    const active = sessions.filter((session) => !session.archived)
    const custom = chatGroups.map((group) => ({
      key: `group-${group.id}`,
      label: group.name,
      group,
      sessions: active.filter((session) => session.groupId === group.id),
    }))
    const ungrouped = active.filter(
      (session) => !session.groupId || !knownGroups.has(session.groupId)
    )
    return {
      custom,
      time: groupSessions(ungrouped, now, t),
      archived: sessions.filter((session) => session.archived),
    }
  }, [chatGroups, now, sessions, t])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      const midnight = new Date(time).setHours(24, 0, 0, 0)
      timer = setTimeout(refresh, midnight - time)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const saveGroup = () => {
    if (!groupEditor) {
      return
    }
    const value = groupEditor.value.trim()
    if (!value) {
      return
    }
    if (groupEditor.mode === 'create') {
      createGroup(value)
    } else if (groupEditor.groupId) {
      renameGroup(groupEditor.groupId, value)
    }
    setGroupEditor(null)
  }

  const deleteGroup = () => {
    if (!deletingGroup) {
      return
    }
    for (const session of sessions) {
      if (session.groupId === deletingGroup.id) {
        moveSessionToGroup(session.id, null)
      }
    }
    removeGroup(deletingGroup.id)
    setDeletingGroup(null)
  }

  return (
    <div className={clsx(styles.sider, mobile && styles.mobile)}>
      <div className={styles.top}>
        <div className={styles.appName} style={{ color: brandColorValue(brandColor) }}>
          <BrandMark icon={brandIcon} size={22} />
          <span className={styles.appNameText}>{brandTitle}</span>
        </div>
        <IconButton
          size="m"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('collapseSiderbarButton')}
          tooltipPlacement="bottom"
          onClick={() => (mobile ? closeMobileSider() : setSiderCollapsed(true))}
        />
      </div>
      <button
        type="button"
        className={styles.newChat}
        onClick={() => {
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      <button
        type="button"
        className={styles.groupBar}
        aria-label={t('newGroup')}
        title={t('newGroup')}
        onClick={() => setGroupEditor({ mode: 'create', value: '' })}
      >
        <span className={styles.groupBarLabel}>
          <IconFolderOutline16 />
          {t('sessionGroups')}
        </span>
        <span className={styles.groupBarPlus}>
          <IconPlusOutline16 />
        </span>
      </button>
      <div className={styles.listWrap}>
        <div className={styles.list}>
          {sections.custom.map((group) => {
            const collapsed = isGroupCollapsed(group.group.id)
            return (
              <div key={group.key} className={styles.section}>
                <div className={styles.groupHeader}>
                  <span className={styles.groupHeaderLabel}>
                    <IconFolderOutline16 />
                    {group.label}
                  </span>
                  <div className={styles.groupHeaderAction}>
                    <IconButton
                      icon={<IconPlusOutline16 />}
                      tooltip={t('newChat')}
                      onClick={() => {
                        newChat(group.group.id)
                        closeMobileSider()
                      }}
                    />
                    <Menu
                      options={[
                        {
                          key: 'rename',
                          label: t('sessionItemMenuRenameOption'),
                          icon: <IconEditOutline16 />,
                          onSelect: () =>
                            setGroupEditor({
                              mode: 'rename',
                              groupId: group.group.id,
                              value: group.group.name,
                            }),
                        },
                        {
                          key: 'delete',
                          label: t('deleteGroup'),
                          icon: <IconTrashOutline16 />,
                          danger: true,
                          onSelect: () => setDeletingGroup(group.group),
                        },
                      ]}
                    >
                      {({ toggle }) => (
                        <IconButton
                          icon={<IconEllipsisOutline16 />}
                          aria-label={t('more')}
                          onClick={toggle}
                        />
                      )}
                    </Menu>
                    <IconButton
                      icon={
                        collapsed ? <IconChevronRightOutline14 /> : <IconChevronDownOutline14 />
                      }
                      tooltip={collapsed ? t('expandGroup') : t('collapseGroup')}
                      aria-expanded={!collapsed}
                      onClick={() => toggleGroup(group.group.id)}
                    />
                  </div>
                </div>
                {collapsed
                  ? null
                  : group.sessions.map((session) => (
                      <SessionItem
                        key={session.id}
                        session={session}
                        active={session.id === activeId}
                        onDelete={() => setDeleting(session)}
                        onMove={() => setMoving(session)}
                      />
                    ))}
              </div>
            )
          })}
          {sections.time.map((group) => (
            <div key={group.key} className={styles.section}>
              <div className={styles.sectionHeader}>{group.label}</div>
              {group.sessions.map((session) => (
                <SessionItem
                  key={session.id}
                  session={session}
                  active={session.id === activeId}
                  onDelete={() => setDeleting(session)}
                  onMove={() => setMoving(session)}
                />
              ))}
            </div>
          ))}
          {sections.archived.length > 0 ? (
            <div className={styles.section}>
              <button
                type="button"
                className={styles.archiveHeader}
                onClick={() => setArchivedOpen((open) => !open)}
              >
                <span className={styles.groupHeaderLabel}>
                  <IconArchiveOutline16 />
                  {t('archived')} ({sections.archived.length})
                </span>
                {archivedOpen ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
              </button>
              {archivedOpen
                ? sections.archived.map((session) => (
                    <SessionItem
                      key={session.id}
                      session={session}
                      active={session.id === activeId}
                      onDelete={() => setDeleting(session)}
                      onMove={() => setMoving(session)}
                    />
                  ))
                : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className={styles.bottom}>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
      {deleting ? (
        <Modal
          title={t('deleteSessionModalContentTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={deletePending}
                onClick={async () => {
                  setDeletePending(true)
                  try {
                    if (await removeSession(deleting.id)) {
                      setDeleting(null)
                    } else {
                      showToast({ key: 'sessionDeleteFailed', type: 'error' })
                    }
                  } finally {
                    setDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteSessionWithFilesDescription')}
        </Modal>
      ) : null}
      {groupEditor ? (
        <Modal
          title={groupEditor.mode === 'create' ? t('newGroup') : t('renameGroup')}
          onClose={() => setGroupEditor(null)}
          footer={
            <>
              <Button variant="outlined" onClick={() => setGroupEditor(null)}>
                {t('cancel')}
              </Button>
              <Button disabled={!groupEditor.value.trim()} onClick={saveGroup}>
                {groupEditor.mode === 'create' ? t('createGroup') : t('save')}
              </Button>
            </>
          }
        >
          <input
            className={styles.groupInput}
            value={groupEditor.value}
            placeholder={t('groupNamePlaceholder')}
            maxLength={40}
            autoFocus
            onChange={(event) =>
              setGroupEditor((editor) =>
                editor ? { ...editor, value: event.target.value } : editor
              )
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                saveGroup()
              }
            }}
          />
        </Modal>
      ) : null}
      {moving ? (
        <Modal
          title={t('moveToGroup')}
          onClose={() => setMoving(null)}
          footer={
            <Button variant="outlined" onClick={() => setMoving(null)}>
              {t('cancel')}
            </Button>
          }
        >
          <div className={styles.groupChoices}>
            <button
              type="button"
              className={clsx(styles.groupChoice, !moving.groupId && styles.groupChoiceActive)}
              onClick={() => {
                moveSessionToGroup(moving.id, null)
                setMoving(null)
              }}
            >
              {t('ungrouped')}
            </button>
            {chatGroups.map((group) => (
              <button
                type="button"
                key={group.id}
                className={clsx(
                  styles.groupChoice,
                  moving.groupId === group.id && styles.groupChoiceActive
                )}
                onClick={() => {
                  moveSessionToGroup(moving.id, group.id)
                  setMoving(null)
                }}
              >
                <IconFolderOutline16 />
                {group.name}
              </button>
            ))}
          </div>
        </Modal>
      ) : null}
      {deletingGroup ? (
        <Modal
          title={t('deleteGroup')}
          onClose={() => setDeletingGroup(null)}
          footer={
            <>
              <Button variant="outlined" onClick={() => setDeletingGroup(null)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" onClick={deleteGroup}>
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('deleteGroupDescription')}
        </Modal>
      ) : null}
    </div>
  )
}

/** 移动端抽屉：浮在页面上方，点空白区域关闭。 */
export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.drawerMask} onClick={closeMobileSider} />
      <div className={styles.drawer}>
        <Sider mobile />
      </div>
    </>
  )
}
