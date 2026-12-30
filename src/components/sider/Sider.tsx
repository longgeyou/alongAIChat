import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconClockOutline16,
  IconCloseFill14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconFilterOutline16,
  IconFolderOpenOutline16,
  IconFolderOutline16,
  IconFolderPlusOutline16,
  IconGridOutline16,
  IconListOutline16,
  IconPanelLeftOutline16,
  IconPluginOutline16,
  IconPlusOutline16,
  IconSearchOutline16,
  IconSelectOutline16,
  IconSettingsOutline16,
  IconSlidersOutline16,
  IconSortOutline16,
  IconTrashOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { BrandMark } from '../base/BrandMark.js'
import { brandColorValue } from '../../app/brand.js'
import { setGroupCollapsed, setSiderCollapsed, useSettings } from '../../services/settings.js'
import {
  moveSessionToGroup,
  newChat,
  removeSession,
  useChatStore,
} from '../../services/chat/store.js'
import {
  MAX_GROUP_DEPTH,
  getGroupDepth,
  getGroupSubtreeHeight,
  isGroupDescendant,
  useSessionGroups,
  type ChatGroup,
} from '../../services/chat/sessionGroupStore.js'
import {
  containerKey,
  groupItemKey,
  sessionItemKey,
  useSidebarLayout,
} from '../../services/chat/sidebarLayout.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { SessionItem } from './SessionItem.js'
import styles from './Sider.module.css'

type GroupEditor = {
  mode: 'create' | 'rename'
  groupId?: string
  parentId?: string | null
  value: string
}

type DragItem = {
  kind: 'group' | 'session'
  id: string
  key: string
}

type DropTarget =
  | { targetKey: string; position: 'before' | 'after' | 'inside' }
  | { rootEnd: true }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MONTH = 30 * DAY
const YEAR = 365 * DAY

/** 会话条项右侧的相对时间，例如“1分钟”“2小时”。 */
const formatRelativeTime = (value: number, now: number, locale: string) => {
  const diff = Math.max(0, now - value)
  if (locale.startsWith('zh')) {
    if (diff < MINUTE) {
      return '刚刚'
    }
    if (diff < HOUR) {
      return `${Math.floor(diff / MINUTE)}分钟`
    }
    if (diff < DAY) {
      return `${Math.floor(diff / HOUR)}小时`
    }
    if (diff < MONTH) {
      return `${Math.floor(diff / DAY)}天`
    }
    if (diff < YEAR) {
      return `${Math.floor(diff / MONTH)}个月`
    }
    return `${Math.floor(diff / YEAR)}年`
  }
  if (diff < MINUTE) {
    return 'just now'
  }
  if (diff < HOUR) {
    return `${Math.floor(diff / MINUTE)}m`
  }
  if (diff < DAY) {
    return `${Math.floor(diff / HOUR)}h`
  }
  if (diff < MONTH) {
    return `${Math.floor(diff / DAY)}d`
  }
  if (diff < YEAR) {
    return `${Math.floor(diff / MONTH)}mo`
  }
  return `${Math.floor(diff / YEAR)}y`
}

/** 展开的侧边栏：标题、新对话、功能占位、按可嵌套分组组织的会话区，以及底部设置；移动端放在抽屉里 */
export const Sider = ({ mobile = false }: { mobile?: boolean }) => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const chatGroups = useSessionGroups((state) => state.groups)
  const createGroup = useSessionGroups((state) => state.createGroup)
  const renameGroup = useSessionGroups((state) => state.renameGroup)
  const setGroupParent = useSessionGroups((state) => state.setGroupParent)
  const removeGroup = useSessionGroups((state) => state.removeGroup)
  const order = useSidebarLayout((state) => state.order)
  const viewMode = useSidebarLayout((state) => state.viewMode)
  const sortMode = useSidebarLayout((state) => state.sortMode)
  const filter = useSidebarLayout((state) => state.filter)
  const placeKey = useSidebarLayout((state) => state.placeKey)
  const setViewMode = useSidebarLayout((state) => state.setViewMode)
  const setSortMode = useSidebarLayout((state) => state.setSortMode)
  const setFilter = useSidebarLayout((state) => state.setFilter)
  const [now, setNow] = useState(Date.now)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<ChatGroup | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [moving, setMoving] = useState<SessionSummary | null>(null)
  const [groupEditor, setGroupEditor] = useState<GroupEditor | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [drag, setDrag] = useState<DragItem | null>(null)
  const [drop, setDrop] = useState<DropTarget | null>(null)
  const dragRef = useRef<DragItem | null>(null)
  const dropRef = useRef<DropTarget | null>(null)
  const groupCollapseMode = useSettings((state) => state.groupCollapseMode)
  const rememberedCollapsed = useSettings((state) => state.collapsedGroupIds)
  const sessionInfoVisible = useSettings((state) => state.sessionInfoVisible)
  const locale = useSettings((state) => state.locale)
  const brandIcon = useSettings((state) => state.brandIcon)
  const brandText = useSettings((state) => state.brandText)
  const brandColor = useSettings((state) => state.brandColor)
  const brandTitle = brandText.trim() || t('appName')
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({})

  // 切换全局策略时丢弃本次会话里的临时展开/收起，立即按新策略显示。
  useEffect(() => {
    setCollapsedOverrides({})
  }, [groupCollapseMode])

  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = setInterval(refresh, 30_000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh()
      }
    }
    refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', refresh)
    }
  }, [])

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

  const setGroupExpandedState = (groupId: string, collapsed: boolean) => {
    setCollapsedOverrides((current) => ({ ...current, [groupId]: collapsed }))
    if (groupCollapseMode === 'remember') {
      setGroupCollapsed(groupId, collapsed)
    }
  }

  const toggleGroup = (groupId: string) => {
    setGroupExpandedState(groupId, !isGroupCollapsed(groupId))
  }

  const expandGroup = (groupId: string) => {
    if (isGroupCollapsed(groupId)) {
      setGroupExpandedState(groupId, false)
    }
  }

  const groupMap = useMemo(
    () => new Map(chatGroups.map((group) => [group.id, group])),
    [chatGroups]
  )
  const sessionMap = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions]
  )
  const childGroups = useMemo(() => {
    const map = new Map<string | null, ChatGroup[]>()
    for (const group of chatGroups) {
      const parentId = group.parentId && groupMap.has(group.parentId) ? group.parentId : null
      const list = map.get(parentId) ?? []
      list.push(group)
      map.set(parentId, list)
    }
    return map
  }, [chatGroups, groupMap])
  const sessionsByGroup = useMemo(() => {
    const map = new Map<string | null, SessionSummary[]>()
    for (const session of sessions) {
      const groupId = session.groupId && groupMap.has(session.groupId) ? session.groupId : null
      const list = map.get(groupId) ?? []
      list.push(session)
      map.set(groupId, list)
    }
    return map
  }, [groupMap, sessions])

  const normalizedSearch = searchQuery.trim().toLowerCase()
  const isSearching = normalizedSearch.length > 0

  const sessionMatches = (session: SessionSummary): boolean => {
    if (filter === 'hideArchived' && session.archived) {
      return false
    }
    if (filter === 'archivedOnly' && !session.archived) {
      return false
    }
    if (isSearching) {
      const title = (session.title || t('untitledChat')).toLowerCase()
      return title.includes(normalizedSearch)
    }
    return true
  }

  const matchingSessions = useMemo(
    () => sessions.filter((session) => sessionMatches(session)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, filter, isSearching, normalizedSearch, t]
  )

  const groupHasVisibleSession = (groupId: string, visited = new Set<string>()): boolean => {
    if (visited.has(groupId)) {
      return false
    }
    visited.add(groupId)
    const direct = sessionsByGroup.get(groupId) ?? []
    if (direct.some((session) => sessionMatches(session))) {
      return true
    }
    return (childGroups.get(groupId) ?? []).some((child) =>
      groupHasVisibleSession(child.id, visited)
    )
  }

  const groupVisible = (group: ChatGroup): boolean => {
    if (filter === 'archivedOnly' || isSearching) {
      return groupHasVisibleSession(group.id)
    }
    return true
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

  /** 容器内所有条目的完整顺序：保存的拖拽顺序 + 新条目追加到末尾。 */
  const fullOrderKeys = (parentId: string | null): string[] => {
    const groups = childGroups.get(parentId) ?? []
    const groupSessionsList = [...(sessionsByGroup.get(parentId) ?? [])].sort(
      (a, b) => b.updatedAt - a.updatedAt
    )
    const present = new Set<string>([
      ...groups.map((group) => groupItemKey(group.id)),
      ...groupSessionsList.map((session) => sessionItemKey(session.id)),
    ])
    const saved = order[containerKey(parentId)] ?? []
    const result = saved.filter((key) => present.has(key))
    const ordered = new Set(result)
    for (const group of groups) {
      const key = groupItemKey(group.id)
      if (!ordered.has(key)) {
        result.push(key)
        ordered.add(key)
      }
    }
    for (const session of groupSessionsList) {
      const key = sessionItemKey(session.id)
      if (!ordered.has(key)) {
        result.push(key)
        ordered.add(key)
      }
    }
    if (sortMode === 'recent') {
      result.sort((a, b) => {
        const score = (key: string) => {
          if (key.startsWith('g:')) {
            return groupScore(key.slice(2))
          }
          return sessionMap.get(key.slice(2))?.updatedAt ?? 0
        }
        return score(b) - score(a)
      })
    }
    return result
  }

  const keyContainer = (key: string): string | null => {
    if (key.startsWith('g:')) {
      const group = groupMap.get(key.slice(2))
      return group?.parentId && groupMap.has(group.parentId) ? group.parentId : null
    }
    const session = sessionMap.get(key.slice(2))
    return session?.groupId && groupMap.has(session.groupId) ? session.groupId : null
  }

  const canMoveGroupTo = (groupId: string, parentId: string | null): boolean => {
    if (!groupMap.has(groupId)) {
      return false
    }
    if (parentId === groupId) {
      return false
    }
    if (parentId) {
      if (!groupMap.has(parentId) || isGroupDescendant(chatGroups, parentId, groupId)) {
        return false
      }
    }
    const parentDepth = parentId ? getGroupDepth(chatGroups, parentId) : 0
    return parentDepth + getGroupSubtreeHeight(chatGroups, groupId) <= MAX_GROUP_DEPTH
  }

  const updateDrag = (item: DragItem | null) => {
    dragRef.current = item
    setDrag(item)
  }

  const updateDrop = (target: DropTarget | null) => {
    const previous = dropRef.current
    if (
      (previous === null && target === null) ||
      (previous &&
        target &&
        'rootEnd' in previous &&
        'rootEnd' in target) ||
      (previous &&
        target &&
        'targetKey' in previous &&
        'targetKey' in target &&
        previous.targetKey === target.targetKey &&
        previous.position === target.position)
    ) {
      return
    }
    dropRef.current = target
    setDrop(target)
  }

  const clearDrag = () => {
    updateDrag(null)
    updateDrop(null)
  }

  const rowDragStart =
    (kind: DragItem['kind'], id: string, key: string) => (event: DragEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement
      if (target.closest('button, input, textarea, [role="menu"]') || viewMode === 'flat') {
        event.preventDefault()
        return
      }
      const item: DragItem = { kind, id, key }
      updateDrag(item)
      if (sortMode !== 'manual') {
        setSortMode('manual')
      }
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', key)
      }
    }

  const rowDragOver =
    (targetKey: string, targetIsGroup: boolean) => (event: DragEvent<HTMLDivElement>) => {
      const dragItem = dragRef.current
      if (!dragItem || dragItem.key === targetKey) {
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height)
      let position: 'before' | 'after' | 'inside'
      if (targetIsGroup && ratio > 0.25 && ratio < 0.75) {
        position = 'inside'
      } else {
        position = ratio < 0.5 ? 'before' : 'after'
      }
      let valid: boolean
      if (position === 'inside') {
        const targetGroupId = targetKey.slice(2)
        valid =
          dragItem.kind === 'session' ? true : canMoveGroupTo(dragItem.id, targetGroupId)
      } else {
        const container = keyContainer(targetKey)
        valid = dragItem.kind === 'session' ? true : canMoveGroupTo(dragItem.id, container)
      }
      if (!valid) {
        updateDrop(null)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move'
      }
      updateDrop({ targetKey, position })
    }

  const applyMove = (dragItem: DragItem, targetParent: string | null, keys: string[]) => {
    if (dragItem.kind === 'session') {
      const session = sessionMap.get(dragItem.id)
      const current = session?.groupId && groupMap.has(session.groupId) ? session.groupId : null
      if (current !== targetParent) {
        moveSessionToGroup(dragItem.id, targetParent)
      }
    } else {
      if (!canMoveGroupTo(dragItem.id, targetParent)) {
        return
      }
      const current = groupMap.get(dragItem.id)?.parentId ?? null
      if (current !== targetParent) {
        setGroupParent(dragItem.id, targetParent)
      }
    }
    placeKey(dragItem.key, targetParent, keys)
    if (targetParent) {
      expandGroup(targetParent)
    }
  }

  const finishDrop = () => {
    const dragItem = dragRef.current
    const target = dropRef.current
    if (!dragItem || !target) {
      clearDrag()
      return
    }
    if ('rootEnd' in target) {
      const siblings = fullOrderKeys(null).filter((key) => key !== dragItem.key)
      applyMove(dragItem, null, [...siblings, dragItem.key])
    } else if (target.position === 'inside') {
      const targetGroupId = target.targetKey.slice(2)
      const siblings = fullOrderKeys(targetGroupId).filter((key) => key !== dragItem.key)
      applyMove(dragItem, targetGroupId, [...siblings, dragItem.key])
    } else {
      const targetParent = keyContainer(target.targetKey)
      const siblings = fullOrderKeys(targetParent).filter((key) => key !== dragItem.key)
      const index = siblings.indexOf(target.targetKey)
      const insertAt =
        index < 0 ? siblings.length : target.position === 'before' ? index : index + 1
      const keys = [...siblings]
      keys.splice(insertAt, 0, dragItem.key)
      applyMove(dragItem, targetParent, keys)
    }
    clearDrag()
  }

  const rowDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    finishDrop()
  }

  const saveGroup = () => {
    if (!groupEditor) {
      return
    }
    const value = groupEditor.value.trim()
    if (!value) {
      return
    }
    if (groupEditor.mode === 'create') {
      const parentId = groupEditor.parentId ?? null
      const allGroups = useSessionGroups.getState().groups
      const parent = parentId ? allGroups.find((group) => group.id === parentId) : undefined
      const depth = parent ? getGroupDepth(allGroups, parent.id) : 0
      if (depth >= MAX_GROUP_DEPTH) {
        setGroupEditor(null)
        return
      }
      const created = createGroup(value, parentId)
      if (created && parentId) {
        expandGroup(parentId)
      }
    } else if (groupEditor.groupId) {
      renameGroup(groupEditor.groupId, value)
    }
    setGroupEditor(null)
  }

  const deleteGroup = () => {
    if (!deletingGroup) {
      return
    }
    const fallbackParent =
      deletingGroup.parentId && groupMap.has(deletingGroup.parentId)
        ? deletingGroup.parentId
        : null
    for (const session of sessions) {
      if (session.groupId === deletingGroup.id) {
        moveSessionToGroup(session.id, fallbackParent)
      }
    }
    removeGroup(deletingGroup.id)
    if (fallbackParent) {
      expandGroup(fallbackParent)
    }
    setDeletingGroup(null)
  }

  const groupTreeChoices = useMemo(() => {
    const list: { group: ChatGroup; depth: number }[] = []
    const walk = (parentId: string | null) => {
      for (const group of childGroups.get(parentId) ?? []) {
        list.push({ group, depth: getGroupDepth(chatGroups, group.id) })
        walk(group.id)
      }
    }
    walk(null)
    return list
  }, [chatGroups, childGroups])

  const viewOptions: MenuOption[] = [
    { key: 'heading-group', heading: true, label: t('viewGrouping') },
    {
      key: 'tree',
      label: t('viewGroupByGroup'),
      icon: <IconFolderOutline16 />,
      checked: viewMode === 'tree',
      onSelect: () => setViewMode('tree'),
    },
    {
      key: 'flat',
      label: t('viewSingleList'),
      icon: <IconListOutline16 />,
      checked: viewMode === 'flat',
      onSelect: () => setViewMode('flat'),
    },
    { key: 'heading-sort', heading: true, label: t('viewSorting'), dividerBefore: true },
    {
      key: 'manual',
      label: t('viewSortManual'),
      icon: <IconSortOutline16 />,
      checked: sortMode === 'manual',
      onSelect: () => setSortMode('manual'),
    },
    {
      key: 'recent',
      label: t('viewSortRecent'),
      icon: <IconClockOutline16 />,
      checked: sortMode === 'recent',
      onSelect: () => setSortMode('recent'),
    },
    { key: 'heading-filter', heading: true, label: t('viewFilter'), dividerBefore: true },
    {
      key: 'hideArchived',
      label: t('viewFilterHideArchived'),
      icon: <IconFilterOutline16 />,
      checked: filter === 'hideArchived',
      onSelect: () => setFilter('hideArchived'),
    },
    {
      key: 'all',
      label: t('viewFilterAll'),
      icon: <IconFilterOutline16 />,
      checked: filter === 'all',
      onSelect: () => setFilter('all'),
    },
    {
      key: 'archivedOnly',
      label: t('viewFilterArchivedOnly'),
      icon: <IconFilterOutline16 />,
      checked: filter === 'archivedOnly',
      onSelect: () => setFilter('archivedOnly'),
    },
  ]

  const renderSession = (session: SessionSummary, depth: number) => {
    const key = sessionItemKey(session.id)
    const dropPosition =
      drop && 'targetKey' in drop && drop.targetKey === key && drop.position !== 'inside'
        ? drop.position
        : null
    return (
      <SessionItem
        key={session.id}
        session={session}
        active={session.id === activeId}
        depth={depth}
        showTime={sessionInfoVisible}
        timeLabel={formatRelativeTime(session.updatedAt, now, locale)}
        dragging={drag?.key === key}
        dropPosition={dropPosition}
        draggable={viewMode === 'tree'}
        onDelete={() => setDeleting(session)}
        onMove={() => setMoving(session)}
        onDragStart={rowDragStart('session', session.id, key)}
        onDragOver={rowDragOver(key, false)}
        onDrop={rowDrop}
        onDragEnd={clearDrag}
      />
    )
  }

  const renderGroup = (group: ChatGroup): ReactNode => {
    const depth = getGroupDepth(chatGroups, group.id)
    const key = groupItemKey(group.id)
    const collapsed = !isSearching && filter !== 'archivedOnly' && isGroupCollapsed(group.id)
    const dropPosition =
      drop && 'targetKey' in drop && drop.targetKey === key ? drop.position : null
    const canAddSubGroup = depth < MAX_GROUP_DEPTH
    const groupMenuOptions: MenuOption[] = [
      ...(canAddSubGroup
        ? [
            {
              key: 'addSubGroup',
              label: t('addSubGroup'),
              icon: <IconFolderPlusOutline16 />,
              onSelect: () =>
                setGroupEditor({ mode: 'create', parentId: group.id, value: '' }),
            },
          ]
        : []),
      {
        key: 'rename',
        label: t('sessionItemMenuRenameOption'),
        icon: <IconEditOutline16 />,
        onSelect: () =>
          setGroupEditor({ mode: 'rename', groupId: group.id, value: group.name }),
      },
      {
        key: 'delete',
        label: t('deleteGroup'),
        icon: <IconTrashOutline16 />,
        danger: true,
        onSelect: () => setDeletingGroup(group),
      },
    ]
    return (
      <div key={group.id} className={styles.groupBlock}>
        <div
          className={clsx(
            styles.groupRow,
            drag?.key === key && styles.dragging,
            dropPosition === 'before' && styles.dropBefore,
            dropPosition === 'after' && styles.dropAfter,
            dropPosition === 'inside' && styles.dropInside
          )}
          style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
          role="treeitem"
          aria-expanded={!collapsed}
          draggable={viewMode === 'tree'}
          onDragStart={rowDragStart('group', group.id, key)}
          onDragOver={rowDragOver(key, true)}
          onDrop={rowDrop}
          onDragEnd={clearDrag}
          onClick={() => toggleGroup(group.id)}
        >
          <span className={clsx(styles.groupIcon, collapsed ? styles.groupIconCollapsed : undefined)}>
            <span className={styles.groupFolder}>
              {collapsed ? <IconFolderOutline16 /> : <IconFolderOpenOutline16 />}
            </span>
            <span className={styles.groupChevron}>
              {collapsed ? <IconChevronRightOutline14 /> : <IconChevronDownOutline14 />}
            </span>
          </span>
          <span className={styles.groupName}>{group.name}</span>
          <span
            className={styles.groupActions}
            onClick={(event) => event.stopPropagation()}
            onDragStart={(event) => event.preventDefault()}
          >
            <Menu options={groupMenuOptions}>
              {({ toggle }) => (
                <IconButton
                  icon={<IconEllipsisOutline16 />}
                  aria-label={t('more')}
                  onClick={toggle}
                />
              )}
            </Menu>
            <IconButton
              icon={<IconPlusOutline16 />}
              tooltip={t('addSessionInGroup')}
              onClick={() => {
                expandGroup(group.id)
                newChat(group.id)
                closeMobileSider()
              }}
            />
          </span>
        </div>
        {!collapsed ? (
          <div className={styles.groupChildren} role="group">
            {renderContainer(group.id, depth)}
          </div>
        ) : null}
      </div>
    )
  }

  const renderContainer = (parentId: string | null, depth: number): ReactNode =>
    fullOrderKeys(parentId).map((key) => {
      if (key.startsWith('g:')) {
        const group = groupMap.get(key.slice(2))
        if (!group || !groupVisible(group)) {
          return null
        }
        return renderGroup(group)
      }
      const session = sessionMap.get(key.slice(2))
      if (!session || !sessionMatches(session)) {
        return null
      }
      return renderSession(session, depth)
    })

  const flatSessions = useMemo(
    () => [...matchingSessions].sort((a, b) => b.updatedAt - a.updatedAt),
    [matchingSessions]
  )

  const showEmptySearch =
    (isSearching || filter === 'archivedOnly') && matchingSessions.length === 0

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
      <div className={styles.featureList}>
        <button type="button" className={styles.featureItem}>
          <span className={styles.featureIcon}>
            <IconPluginOutline16 />
          </span>
          <span className={styles.featureLabel}>{t('sidebarFeatureOne')}</span>
        </button>
        <button type="button" className={styles.featureItem}>
          <span className={styles.featureIcon}>
            <IconGridOutline16 />
          </span>
          <span className={styles.featureLabel}>{t('sidebarFeatureMore')}</span>
        </button>
      </div>
      <div className={styles.sessionArea}>
        <div className={styles.areaHeader}>
          <span className={styles.areaTitle}>{t('sidebarSessionArea')}</span>
          <div className={styles.areaActions}>
            <IconButton
              icon={<IconSelectOutline16 />}
              tooltip={t('selectSessionsHint')}
              onClick={() => undefined}
            />
            <IconButton
              icon={<IconSearchOutline16 />}
              tooltip={t('searchSessions')}
              aria-pressed={searchOpen}
              className={clsx(searchOpen && styles.headerActionActive)}
              onClick={() => {
                if (searchOpen) {
                  setSearchOpen(false)
                  setSearchQuery('')
                } else {
                  setSearchOpen(true)
                }
              }}
            />
            <Menu options={viewOptions}>
              {({ toggle }) => (
                <IconButton
                  icon={<IconSlidersOutline16 />}
                  tooltip={t('viewOptions')}
                  onClick={toggle}
                />
              )}
            </Menu>
            <IconButton
              icon={<IconFolderPlusOutline16 />}
              tooltip={t('addGroup')}
              onClick={() => setGroupEditor({ mode: 'create', parentId: null, value: '' })}
            />
          </div>
        </div>
        {searchOpen ? (
          <div className={styles.searchBox}>
            <span className={styles.searchIcon}>
              <IconSearchOutline16 />
            </span>
            <input
              className={styles.searchInput}
              value={searchQuery}
              autoFocus
              placeholder={t('searchSessions')}
              aria-label={t('searchSessions')}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            <button
              type="button"
              className={styles.searchClear}
              aria-label={t('close')}
              onClick={() => {
                setSearchQuery('')
                setSearchOpen(false)
              }}
            >
              <IconCloseFill14 />
            </button>
          </div>
        ) : null}
        <div className={styles.listWrap}>
          <div className={styles.list} role="tree" aria-label={t('sidebarSessionArea')}>
            {viewMode === 'flat'
              ? flatSessions.map((session) => renderSession(session, 0))
              : renderContainer(null, 0)}
            {showEmptySearch ? (
              <div className={styles.emptyState}>{t('searchSessionsNoResult')}</div>
            ) : null}
            {viewMode === 'tree' ? (
              <div
                className={clsx(
                  styles.rootDropZone,
                  drop && 'rootEnd' in drop && styles.rootDropActive
                )}
                onDragOver={(event) => {
                  if (!dragRef.current) {
                    return
                  }
                  event.preventDefault()
                  if (event.dataTransfer) {
                    event.dataTransfer.dropEffect = 'move'
                  }
                  updateDrop({ rootEnd: true })
                }}
                onDrop={rowDrop}
              />
            ) : null}
          </div>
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
            {groupTreeChoices.map(({ group, depth }) => (
              <button
                type="button"
                key={group.id}
                className={clsx(
                  styles.groupChoice,
                  moving.groupId === group.id && styles.groupChoiceActive
                )}
                style={{ paddingLeft: `${12 + (depth - 1) * 16}px` }}
                onClick={() => {
                  moveSessionToGroup(moving.id, group.id)
                  expandGroup(group.id)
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
