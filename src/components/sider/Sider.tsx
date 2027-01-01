import clsx from 'clsx'
import { createPortal } from 'react-dom'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconArchiveOutline16,
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconChartOutline16,
  IconCpuOutline16,
  IconCubeOutline16,
  IconDatabaseOutline16,
  IconGridOutline16,
  IconTerminalOutline16,
  IconUsersOutline16,
  IconClockOutline16,
  IconCloseFill14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconFilterOutline16,
  IconFolderOpenOutline16,
  IconFolderOutline16,
  IconFolderPlusOutline16,
  IconDownloadOutline16,
  IconListOutline16,
  IconPanelLeftOutline16,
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
import {
  SIDER_WIDTH_MAX,
  SIDER_WIDTH_MIN,
  setGroupCollapsed,
  setSiderCollapsed,
  setSiderWidth,
  useSettings,
} from '../../services/settings.js'
import {
  moveSessionToGroup,
  newChat,
  removeSession,
  setSessionArchived,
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
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { exportSelectedHistoryText } from '../../services/chat/backup.js'
import { exportData } from '../../services/data.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import { useAppView } from '../../app/viewState.js'
import { logoutSession, useAuth, useIsAdmin } from '../../services/auth.js'
import { activateUser, useUsers } from '../../services/users.js'
import { SessionItem } from './SessionItem.js'
import { SidebarCheckbox } from './SidebarCheckbox.js'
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

type MultiDeletePlan = {
  sessionIds: string[]
  groupIds: string[]
}

type GroupSelectionState = 'all' | 'none' | 'partial'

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

/** 触发浏览器下载；延迟释放 URL，避免部分浏览器取消下载。 */
const downloadBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 展开的侧边栏：标题、新对话、功能占位、按可嵌套分组组织的会话区，以及底部设置；移动端放在抽屉里 */
export const Sider = ({ mobile = false, collapsed = false }: { mobile?: boolean; collapsed?: boolean }) => {
  const t = useTranslate()
  const view = useAppView((state) => state.view)
  const isAdmin = useIsAdmin()
  const authLocal = useAuth((state) => state.local)
  const authName = useAuth((state) => state.name)
  const setView = useAppView((state) => state.setView)
  const moreItems = [
    { id: 'users', icon: <IconUsersOutline16 />, label: t('navUsers') },
    { id: 'stats', icon: <IconChartOutline16 />, label: t('navStats') },
    { id: 'backend', icon: <IconTerminalOutline16 />, label: t('navBackend') },
    { id: 'data', icon: <IconDatabaseOutline16 />, label: t('navData') },
  ] as const
  const moreActive = moreItems.some((item) => item.id === view)
  const users = useUsers((state) => state.users)
  const activeUserId = useUsers((state) => state.activeUserId)
  const [userPopOpen, setUserPopOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const {
    anchorRef: moreAnchorRef,
    floatingRef: moreFloatingRef,
    position: morePosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(moreOpen, {
    side: 'bottom',
    align: 'start',
    offset: 6,
  })
  useDismiss(moreOpen, [moreAnchorRef, moreFloatingRef], () => setMoreOpen(false))
  const activeUser = users.find((user) => user.id === activeUserId)
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const newChatGroupId = useChatStore((state) => state.newChatGroupId)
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
  const [selectMode, setSelectMode] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  /** 显式点击分组复选框后标记为“全部有”的分组；子项逐个勾满不会自动加入。 */
  const [groupAllKeys, setGroupAllKeys] = useState<Set<string>>(() => new Set())
  const [multiDeletePlan, setMultiDeletePlan] = useState<MultiDeletePlan | null>(null)
  const [multiDeletePending, setMultiDeletePending] = useState(false)
  const [pendingNewChat, setPendingNewChat] = useState<{
    groupId: string
    createdAt: number
  } | null>(null)
  const [exportingSelected, setExportingSelected] = useState(false)
  const [drag, setDrag] = useState<DragItem | null>(null)
  const [drop, setDrop] = useState<DropTarget | null>(null)
  const [resizingWidth, setResizingWidth] = useState<number | null>(null)
  const dragRef = useRef<DragItem | null>(null)
  const dropRef = useRef<DropTarget | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const groupCollapseMode = useSettings((state) => state.groupCollapseMode)
  const rememberedCollapsed = useSettings((state) => state.collapsedGroupIds)
  const sessionInfoVisible = useSettings((state) => state.sessionInfoVisible)
  const locale = useSettings((state) => state.locale)
  const brandIcon = useSettings((state) => state.brandIcon)
  const brandText = useSettings((state) => state.brandText)
  const siderWidth = useSettings((state) => state.siderWidth)
  const brandTitle = brandText.trim() || t('appName')
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({})

  // 切换全局策略时丢弃本次会话里的临时展开/收起，立即按新策略显示。
  useEffect(() => {
    setCollapsedOverrides({})
  }, [groupCollapseMode])

  useEffect(() => {
    if (!searchOpen) {
      return
    }
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [searchOpen])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (mobile) {
      return
    }
    event.preventDefault()
    const startX = event.clientX
    const startWidth = resizingWidth ?? siderWidth
    let latest = startWidth
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.min(
        SIDER_WIDTH_MAX,
        Math.max(SIDER_WIDTH_MIN, Math.round(startWidth + moveEvent.clientX - startX))
      )
      setResizingWidth(latest)
    }
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.style.removeProperty('cursor')
      document.body.style.removeProperty('user-select')
      setResizingWidth(null)
      setSiderWidth(latest)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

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

  useEffect(() => {
    setSelectedKeys((current) => {
      const next = new Set(
        [...current].filter((key) => key.startsWith('s:') && sessionMap.has(key.slice(2)))
      )
      return next.size === current.size ? current : next
    })
    setGroupAllKeys((current) => {
      const next = new Set([...current].filter((id) => groupMap.has(id)))
      return next.size === current.size ? current : next
    })
  }, [groupMap, sessionMap])

  // 没有对话轮次的“新增会话”占位只保留一个：发送消息、切换会话或分组消失时清除。
  useEffect(() => {
    if (!pendingNewChat) {
      return
    }
    if (
      newChatGroupId !== pendingNewChat.groupId ||
      !groupMap.has(pendingNewChat.groupId)
    ) {
      setPendingNewChat(null)
    }
  }, [groupMap, newChatGroupId, pendingNewChat])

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

  /** 每个分组当前可见（符合筛选与搜索）的后代会话键，用于三态勾选与删除判断。 */
  const groupSessionKeys = useMemo(() => {
    const map = new Map<string, string[]>()
    const collect = (groupId: string): string[] => {
      const cached = map.get(groupId)
      if (cached) {
        return cached
      }
      const keys: string[] = []
      for (const session of sessionsByGroup.get(groupId) ?? []) {
        if (sessionMatches(session)) {
          keys.push(sessionItemKey(session.id))
        }
      }
      for (const child of childGroups.get(groupId) ?? []) {
        keys.push(...collect(child.id))
      }
      map.set(groupId, keys)
      return keys
    }
    for (const group of chatGroups) {
      collect(group.id)
    }
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsByGroup, childGroups, chatGroups, sessions, filter, isSearching, normalizedSearch, t])

  // 分组不再全部选中时，自动撤销其“全部有”标记，之后即使子项再被逐个勾满也保持“部分有”。
  useEffect(() => {
    setGroupAllKeys((current) => {
      if (current.size === 0) {
        return current
      }
      const next = new Set(current)
      let changed = false
      for (const id of current) {
        const keys = groupSessionKeys.get(id) ?? []
        let count = 0
        for (const key of keys) {
          if (selectedKeys.has(key)) {
            count += 1
          }
        }
        if (keys.length === 0 || count < keys.length) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [groupSessionKeys, selectedKeys])

  const selectableSessionKeys = useMemo(
    () => matchingSessions.map((session) => sessionItemKey(session.id)),
    [matchingSessions]
  )
  const selectedVisibleKeys = selectableSessionKeys.filter((key) => selectedKeys.has(key))
  const allSelected =
    selectableSessionKeys.length > 0 && selectedVisibleKeys.length === selectableSessionKeys.length
  const someSelected = selectedVisibleKeys.length > 0 && !allSelected

  const getGroupSelectionState = (groupId: string): GroupSelectionState => {
    const keys = groupSessionKeys.get(groupId) ?? []
    let count = 0
    for (const key of keys) {
      if (selectedKeys.has(key)) {
        count += 1
      }
    }
    if (keys.length > 0 && count === keys.length && groupAllKeys.has(groupId)) {
      return 'all'
    }
    return count > 0 ? 'partial' : 'none'
  }

  const collectSubtreeGroupIds = (groupId: string): string[] => {
    const ids: string[] = []
    const seen = new Set<string>()
    const walk = (id: string) => {
      if (seen.has(id)) {
        return
      }
      seen.add(id)
      ids.push(id)
      for (const child of childGroups.get(id) ?? []) {
        walk(child.id)
      }
    }
    walk(groupId)
    return ids
  }

  const clearAncestorGroupAllFlags = (sessionKey: string) => {
    const session = sessionMap.get(sessionKey.slice(2))
    let parent = session?.groupId && groupMap.has(session.groupId) ? session.groupId : null
    const ancestors: string[] = []
    const seen = new Set<string>()
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      ancestors.push(parent)
      parent = groupMap.get(parent)?.parentId ?? null
    }
    if (ancestors.length === 0) {
      return
    }
    setGroupAllKeys((current) => {
      if (!ancestors.some((id) => current.has(id))) {
        return current
      }
      const next = new Set(current)
      for (const id of ancestors) {
        next.delete(id)
      }
      return next
    })
  }

  /** 单个会话勾选只影响会话本身，不会把分组自动变成“全部有”。 */
  const toggleSelected = (key: string) => {
    clearAncestorGroupAllFlags(key)
    setSelectedKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  const toggleGroupSelection = (groupId: string) => {
    const keys = groupSessionKeys.get(groupId) ?? []
    if (keys.length === 0) {
      return
    }
    const selecting = getGroupSelectionState(groupId) !== 'all'
    const subtreeIds = collectSubtreeGroupIds(groupId)
    setSelectedKeys((current) => {
      const next = new Set(current)
      for (const key of keys) {
        if (selecting) {
          next.add(key)
        } else {
          next.delete(key)
        }
      }
      return next
    })
    setGroupAllKeys((current) => {
      const next = new Set(current)
      for (const id of subtreeIds) {
        if (selecting) {
          next.add(id)
        } else {
          next.delete(id)
        }
      }
      return next
    })
  }

  const toggleSelectAll = () => {
    const selecting = !allSelected
    setSelectedKeys((current) => {
      const next = new Set(current)
      for (const key of selectableSessionKeys) {
        if (selecting) {
          next.add(key)
        } else {
          next.delete(key)
        }
      }
      return next
    })
    setGroupAllKeys(
      selecting
        ? new Set(
            chatGroups
              .filter((group) => (groupSessionKeys.get(group.id) ?? []).length > 0)
              .map((group) => group.id)
          )
        : new Set()
    )
  }

  const archiveSelectedSessions = () => {
    for (const key of selectedVisibleKeys) {
      setSessionArchived(key.slice(2), true)
    }
    setSelectedKeys(new Set())
    setGroupAllKeys(new Set())
  }

  const exportSelectedSessions = async () => {
    const ids = selectedVisibleKeys.map((key) => key.slice(2))
    if (ids.length === 0 || exportingSelected) {
      return
    }
    setExportingSelected(true)
    try {
      const { name, blob } = await exportSelectedHistoryText(ids)
      downloadBlob(name, blob)
    } catch (error) {
      showToast({
        key: 'historyExportFailed',
        params: { message: error instanceof Error ? error.message : String(error) },
        type: 'error',
      })
    } finally {
      setExportingSelected(false)
    }
  }

  const exportSelectedSessionsDatabase = async (format: 'zip' | 'db') => {
    const ids = selectedVisibleKeys.map((key) => key.slice(2))
    if (ids.length === 0 || exportingSelected) {
      return
    }
    setExportingSelected(true)
    try {
      const blob = await exportData({ scope: 'sessions', format, sessionIds: ids })
      const stamp = new Date()
        .toISOString()
        .replace(/[-:TZ.]/g, '')
        .slice(0, 14)
      downloadBlob(`alongAIChat-sessions-${stamp}.${format}`, blob)
    } catch (error) {
      showToast({
        key: 'historyExportFailed',
        params: { message: error instanceof Error ? error.message : String(error) },
        type: 'error',
      })
    } finally {
      setExportingSelected(false)
    }
  }

  const buildMultiDeletePlan = (): MultiDeletePlan => {
    const groupIds = new Set<string>()
    for (const group of chatGroups) {
      // 只有分组本身处于“全部有”状态才删除分组；逐个勾满子项只会是“部分有”。
      if (getGroupSelectionState(group.id) === 'all') {
        for (const id of collectSubtreeGroupIds(group.id)) {
          groupIds.add(id)
        }
      }
    }
    return {
      sessionIds: selectedVisibleKeys.map((key) => key.slice(2)),
      groupIds: [...groupIds],
    }
  }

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

  const multiSelectOptions: MenuOption[] = [
    {
      key: 'delete',
      label: t('delete'),
      icon: <IconTrashOutline16 />,
      danger: true,
      onSelect: () => {
        const plan = buildMultiDeletePlan()
        if (plan.sessionIds.length > 0 || plan.groupIds.length > 0) {
          setMultiDeletePlan(plan)
        }
      },
    },
    {
      key: 'archiveAll',
      label: t('multiSelectArchiveAll'),
      icon: <IconArchiveOutline16 />,
      onSelect: archiveSelectedSessions,
    },
    {
      key: 'export',
      label: t('multiSelectExport'),
      icon: <IconDownloadOutline16 />,
      disabled: exportingSelected,
      onSelect: () => void exportSelectedSessions(),
    },
    {
      key: 'exportDatabaseZip',
      label: t('multiSelectExportDbZip'),
      icon: <IconDatabaseOutline16 />,
      disabled: exportingSelected,
      onSelect: () => void exportSelectedSessionsDatabase('zip'),
    },
    {
      key: 'exportDatabaseFile',
      label: t('multiSelectExportDbFile'),
      icon: <IconDatabaseOutline16 />,
      disabled: exportingSelected,
      onSelect: () => void exportSelectedSessionsDatabase('db'),
    },
  ]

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
        selectable={selectMode}
        selected={selectMode && selectedKeys.has(key)}
        onToggleSelect={() => toggleSelected(key)}
        dragging={drag?.key === key}
        dropPosition={dropPosition}
        draggable={viewMode === 'tree' && !selectMode}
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
    const groupSelection =
      selectMode ? getGroupSelectionState(group.id) : ('none' as GroupSelectionState)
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
            groupSelection === 'all' && styles.groupSelected,
            groupSelection === 'partial' && styles.groupPartial,
            drag?.key === key && styles.dragging,
            dropPosition === 'before' && styles.dropBefore,
            dropPosition === 'after' && styles.dropAfter,
            dropPosition === 'inside' && styles.dropInside
          )}
          style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
          role="treeitem"
          aria-expanded={!collapsed}
          draggable={viewMode === 'tree' && !selectMode}
          onDragStart={rowDragStart('group', group.id, key)}
          onDragOver={rowDragOver(key, true)}
          onDrop={rowDrop}
          onDragEnd={clearDrag}
          onClick={() => {
            if (selectMode) {
              toggleGroupSelection(group.id)
              return
            }
            toggleGroup(group.id)
          }}
        >
          {selectMode ? (
            <SidebarCheckbox
              checked={groupSelection === 'all'}
              indeterminate={groupSelection === 'partial'}
              label={group.name}
              onChange={() => toggleGroupSelection(group.id)}
            />
          ) : null}
          <span
            className={clsx(styles.groupIcon, collapsed ? styles.groupIconCollapsed : undefined)}
            onClick={(event) => {
              event.stopPropagation()
              toggleGroup(group.id)
            }}
          >
            <span className={styles.groupFolder}>
              {collapsed ? <IconFolderOutline16 /> : <IconFolderOpenOutline16 />}
            </span>
            <span className={styles.groupChevron}>
              {collapsed ? <IconChevronRightOutline14 /> : <IconChevronDownOutline14 />}
            </span>
          </span>
          <span className={styles.groupName}>{group.name}</span>
          {selectMode ? null : (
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
                setPendingNewChat({ groupId: group.id, createdAt: Date.now() })
                newChat(group.id)
                setView('chat')
                closeMobileSider()
              }}
            />
            </span>
          )}
        </div>
        {!collapsed ? (
          <div className={styles.groupChildren} role="group">
            {!selectMode && pendingNewChat?.groupId === group.id ? (
              <SessionItem
                key="pending-new-chat"
                session={{
                  id: 'pending-new-chat',
                  title: '',
                  createdAt: pendingNewChat.createdAt,
                  updatedAt: pendingNewChat.createdAt,
                  groupId: group.id,
                  archived: false,
                }}
                active
                depth={depth}
                showTime={sessionInfoVisible}
                timeLabel={formatRelativeTime(pendingNewChat.createdAt, now, locale)}
                actions={false}
                onDelete={() => undefined}
                onMove={() => undefined}
                onSelect={() => {
                  setView('chat')
                  newChat(group.id)
                }}
              />
            ) : null}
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

  const enterSelectMode = () => {
    setSearchOpen(false)
    setSearchQuery('')
    setSelectMode(true)
  }

  const exitSelectMode = () => {
    setSelectMode(false)
    setSelectedKeys(new Set())
    setGroupAllKeys(new Set())
  }

  const showEmptySearch =
    (isSearching || filter === 'archivedOnly') && matchingSessions.length === 0

  return (
    <div
      className={clsx(
        styles.sider,
        mobile && styles.mobile,
        !mobile && collapsed && styles.siderCollapsed,
        resizingWidth !== null && styles.resizing
      )}
      style={mobile ? undefined : { width: collapsed ? 0 : (resizingWidth ?? siderWidth) }}
    >
      <div
        className={styles.siderInner}
        style={mobile ? undefined : { width: resizingWidth ?? siderWidth }}
        aria-hidden={!mobile && collapsed ? true : undefined}
      >
      <div className={styles.top}>
        <div className={styles.appName}>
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
          setView('chat')
          newChat()
          closeMobileSider()
        }}
      >
        <span className={styles.newChatIcon}>
          <NewChatIcon />
        </span>
        {t('newChat')}
      </button>
      {isAdmin ? (
      <div className={styles.featureList}>
        {(
          [
            { id: 'deepseek', icon: <IconCubeOutline16 />, label: t('navDeepseek') },
            { id: 'ollama', icon: <IconCpuOutline16 />, label: t('navOllama') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            className={clsx(styles.featureItem, view === item.id && styles.featureItemActive)}
            onClick={() => {
              setView(item.id)
              closeMobileSider()
            }}
          >
            <span className={styles.featureIcon}>{item.icon}</span>
            <span className={styles.featureLabel}>{item.label}</span>
          </button>
        ))}
        <button
          ref={moreAnchorRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          className={clsx(styles.featureItem, moreActive && styles.featureItemActive)}
          onClick={() => setMoreOpen((value) => !value)}
        >
          <span className={styles.featureIcon}>
            <IconGridOutline16 />
          </span>
          <span className={styles.featureLabel}>{t('navMore')}</span>
        </button>
        {moreOpen
          ? createPortal(
              <div
                ref={moreFloatingRef}
                className={styles.moreMenu}
                role="menu"
                style={morePosition ?? { top: 0, left: 0, visibility: 'hidden' }}
              >
                {moreItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    className={clsx(
                      styles.moreMenuItem,
                      view === item.id && styles.moreMenuItemActive
                    )}
                    onClick={() => {
                      setView(item.id)
                      setMoreOpen(false)
                      closeMobileSider()
                    }}
                  >
                    <span className={styles.moreMenuIcon}>{item.icon}</span>
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>,
              document.body
            )
          : null}
      </div>
      ) : null}
      <div className={styles.sessionArea}>
        <div className={clsx(styles.areaHeader, searchOpen && styles.areaHeaderSearching)}>
          {searchOpen ? (
            <div className={styles.searchOverlay}>
              <div className={styles.searchBox}>
                <span className={styles.searchIcon}>
                  <IconSearchOutline16 />
                </span>
                <input
                  ref={searchInputRef}
                  className={styles.searchInput}
                  value={searchQuery}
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
            </div>
          ) : (
            <>
              <div className={styles.areaLeft}>
                {selectMode ? (
                  <div className={styles.selectBar}>
                    <SidebarCheckbox
                      checked={allSelected}
                      indeterminate={someSelected}
                      label={t('selectAllSessions')}
                      onChange={toggleSelectAll}
                    />
                    <Menu options={multiSelectOptions}>
                      {({ toggle }) => (
                        <IconButton
                          icon={<IconEllipsisOutline16 />}
                          tooltip={t('more')}
                          onClick={toggle}
                        />
                      )}
                    </Menu>
                  </div>
                ) : (
                  <span className={styles.areaTitle}>{t('sidebarSessionArea')}</span>
                )}
              </div>
              <div className={styles.areaActions}>
                <IconButton
                  icon={selectMode ? <IconCloseFill14 /> : <IconSelectOutline16 />}
                  tooltip={selectMode ? t('exitMultiSelect') : t('selectSessions')}
                  aria-pressed={selectMode}
                  className={clsx(selectMode && styles.headerActionActive)}
                  onClick={() => {
                    if (selectMode) {
                      exitSelectMode()
                    } else {
                      enterSelectMode()
                    }
                  }}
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
                      exitSelectMode()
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
            </>
          )}
        </div>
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
        <div className={styles.userSwitchWrap}>
          {authLocal ? (
          <button
            type="button"
            className={styles.userSwitch}
            aria-haspopup="menu"
            aria-expanded={userPopOpen}
            title={t('usersSwitch')}
            onClick={() => setUserPopOpen((open) => !open)}
          >
            <span className={styles.userAvatar} aria-hidden="true">
              {Array.from(activeUser?.name ?? '默')[0] ?? '默'}
            </span>
            <span className={styles.userName}>{activeUser?.name ?? t('usersDefaultName')}</span>
            <span className={styles.userChevron}>
              <IconChevronDownOutline14 />
            </span>
          </button>
          ) : (
            <button
              type="button"
              className={styles.userSwitch}
              title={t('authLogout')}
              onClick={() => {
                void logoutSession()
                  .catch(() => {})
                  .finally(() => window.location.reload())
              }}
            >
              <span className={styles.userAvatar} aria-hidden="true">
                {Array.from(authName || activeUser?.name || '?')[0] ?? '?'}
              </span>
              <span className={styles.userName}>{authName || activeUser?.name || t('usersDefaultName')}</span>
              <span className={styles.userLogout}>{t('authLogout')}</span>
            </button>
          )}
          {authLocal && userPopOpen ? (
            <>
              <div className={styles.userPopMask} onClick={() => setUserPopOpen(false)} />
              <div className={styles.userPop} role="menu">
                <div className={styles.userPopTitle}>{t('usersPopTitle')}</div>
                {users.map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    role="menuitem"
                    className={clsx(styles.userPopItem, user.id === activeUserId && styles.userPopItemActive)}
                    onClick={() => {
                      setUserPopOpen(false)
                      if (user.id !== activeUserId) {
                        void activateUser(user.id)
                      }
                    }}
                  >
                    <span className={styles.userAvatar} aria-hidden="true">
                      {Array.from(user.name)[0] ?? '?'}
                    </span>
                    <span className={styles.userName}>{user.name}</span>
                    {user.id === activeUserId ? (
                      <span className={styles.userPopCheck}>
                        <IconCheckOutline16 />
                      </span>
                    ) : (
                      <span className={styles.userPopCount}>
                        {t('usersPopSessions', { count: user.sessionCount ?? 0 })}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
        <button type="button" className={styles.settings} onClick={() => openSettings('general')}>
          <span className={styles.settingsIcon}>
            <IconSettingsOutline16 />
          </span>
          <span className={styles.settingsLabel}>{t('settings')}</span>
        </button>
      </div>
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
      {multiDeletePlan ? (
        <Modal
          title={t('multiDeleteTitle')}
          onClose={() => {
            if (!multiDeletePending) {
              setMultiDeletePlan(null)
            }
          }}
          footer={
            <>
              <Button
                variant="outlined"
                disabled={multiDeletePending}
                onClick={() => setMultiDeletePlan(null)}
              >
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={multiDeletePending}
                onClick={async () => {
                  const plan = multiDeletePlan
                  setMultiDeletePending(true)
                  try {
                    const groupSet = new Set(plan.groupIds)
                    const fallbackFor = (groupId: string | null | undefined) => {
                      let current = groupId ?? null
                      const seen = new Set<string>()
                      while (current && groupSet.has(current) && !seen.has(current)) {
                        seen.add(current)
                        current = groupMap.get(current)?.parentId ?? null
                      }
                      return current && groupMap.has(current) ? current : null
                    }
                    const selectedIds = new Set(plan.sessionIds)
                    for (const session of useChatStore.getState().sessions) {
                      if (
                        !selectedIds.has(session.id) &&
                        session.groupId &&
                        groupSet.has(session.groupId)
                      ) {
                        moveSessionToGroup(session.id, fallbackFor(session.groupId))
                      }
                    }
                    for (const id of plan.sessionIds) {
                      await removeSession(id)
                    }
                    for (const id of plan.groupIds) {
                      removeGroup(id)
                    }
                    setSelectedKeys(new Set())
                    setGroupAllKeys(new Set())
                    setMultiDeletePlan(null)
                  } finally {
                    setMultiDeletePending(false)
                  }
                }}
              >
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('multiDeleteDescription')}
        </Modal>
      ) : null}
      {mobile || collapsed ? null : (
        <div
          className={clsx(
            styles.resizeHandle,
            resizingWidth !== null && styles.resizeHandleActive
          )}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('resizeSidebar')}
          onPointerDown={startResize}
        />
      )}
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
